-- Run on the approved pilot primary using an existing read-only principal.
WITH
clock AS (SELECT UTC_TIMESTAMP(3) AS utc_now, UTC_DATE() AS utc_day),
chat AS (
  SELECT id, status, activated_at, lease_expires_at
  FROM ai_transmission_permits
  WHERE scope = 'AI_CHAT' AND operation = 'ai-chat-mvp-v1'
),
unknown_events AS (
  SELECT p.id, MIN(a.created_at) AS detected_at
  FROM audit_logs a
  JOIN chat p ON p.id = a.entity_id
  WHERE a.entity = 'AiTransmissionPermit'
    AND a.action IN ('AI_PERMIT_TIMED_OUT_UNCONFIRMED', 'AI_PERMIT_ORPHANED')
  GROUP BY p.id
),
counts AS (
SELECT c.utc_now,
  (SELECT COUNT(*) FROM unknown_events e
     WHERE e.detected_at > c.utc_now - INTERVAL 10 MINUTE AND e.detected_at <= c.utc_now) AS unknown_last_10m,
  (SELECT COUNT(*) FROM chat p
     WHERE p.status IN ('TIMED_OUT_UNCONFIRMED','ORPHANED_UNCONFIRMED')
        OR (p.status = 'ACTIVE' AND p.lease_expires_at <= c.utc_now)) AS unresolved_total,
  (SELECT COUNT(*) FROM chat p LEFT JOIN unknown_events e ON e.id = p.id
     WHERE (p.status IN ('TIMED_OUT_UNCONFIRMED','ORPHANED_UNCONFIRMED')
            OR (p.status = 'ACTIVE' AND p.lease_expires_at <= c.utc_now))
       AND COALESCE(e.detected_at, p.lease_expires_at, p.activated_at) >= c.utc_day
       AND COALESCE(e.detected_at, p.lease_expires_at, p.activated_at) <= c.utc_now) AS unresolved_detected_today_utc,
  (SELECT COUNT(*) FROM chat p
     WHERE p.status = 'ACTIVE' AND p.lease_expires_at <= c.utc_now) AS expired_active_pending_sweep,
  (SELECT COUNT(*) FROM chat p
     WHERE p.activated_at >= c.utc_day AND p.activated_at <= c.utc_now) AS activations_today_utc
FROM clock c
)
SELECT counts.*,
  CASE
    WHEN unknown_last_10m >= 2 THEN 'KILL_SWITCH'
    WHEN expired_active_pending_sweep > 0 THEN 'PAUSE_UNVERIFIED_EXPIRY'
    WHEN unresolved_detected_today_utc >= 5 THEN 'STOP_END_OF_DAY'
    WHEN unknown_last_10m = 1 THEN 'ALERT_REVIEW'
    ELSE 'MONITOR'
  END AS operator_signal
FROM counts;
