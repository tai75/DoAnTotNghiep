const { z } = require('zod');
const ApiError = require('../utils/apiError');
const { createOAuthSessions, parseVerifiedGoogleClaims, sanitizeReturnTo } = require('./oauthSessions.service');

const registrationFields = {
  fullName: z.string().trim().min(2).max(150),
  phone: z.string().trim().max(30).optional(),
  companyName: z.string().trim().min(2).max(180)
};

async function createRegisteredUser(transaction, { email, passwordHash, fullName, phone, role, companyName }) {
  const user = await transaction.user.create({ data: { email, passwordHash, fullName, phone, role } });
  if (role === 'CANDIDATE') {
    await transaction.candidate.create({ data: { userId: user.id, isSearchable: false } });
  } else {
    const company = await transaction.company.create({ data: { name: companyName, verificationStatus: 'UNVERIFIED' } });
    await transaction.recruiter.create({ data: { userId: user.id, companyId: company.id } });
  }
  return user;
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    phone: user.phone,
    role: user.role,
    status: user.status
  };
}

function googleSignInRequired() {
  return new ApiError(409, 'Vui lòng quay lại trang đăng nhập và dùng phương thức đăng nhập hiện tại.', {
    code: 'GOOGLE_SIGN_IN_REQUIRED'
  });
}

function findIdentity(database, identity) {
  return database.oAuthIdentity.findUnique({ where: { provider_subject: identity }, select: { userId: true } });
}

async function registrationExists(database, { identity, email }) {
  if (await findIdentity(database, identity)) return true;
  return Boolean(await database.user.findUnique({ where: { email }, select: { id: true } }));
}

async function claimPendingRegistration(transaction, browserHandle) {
  const onboarding = createOAuthSessions({ database: transaction });
  try {
    return await onboarding.consumeGoogleOnboarding(browserHandle);
  } catch (error) {
    if (error.details?.code === 'GOOGLE_ONBOARDING_EXPIRED') {
      const consumed = await onboarding.findConsumedGoogleOnboarding(browserHandle);
      if (consumed && await findIdentity(transaction, { provider: consumed.provider, subject: consumed.subject })) {
        throw googleSignInRequired();
      }
    }
    throw error;
  }
}

async function completeGoogleRegistration(database, runSerializable, browserHandle, input) {
  let registration;
  try {
    return await runSerializable(database, async transaction => {
      const pending = await claimPendingRegistration(transaction, browserHandle);
      // Gmail/Workspace authority was checked when the verified claims were stored.
      const claims = parseVerifiedGoogleClaims({ sub: pending.subject, email: pending.email, email_verified: true });
      if (!claims || pending.provider !== 'GOOGLE' || claims.email !== pending.email) throw googleSignInRequired();

      const identity = { provider: 'GOOGLE', subject: Buffer.from(claims.sub, 'ascii') };
      registration = { identity, email: claims.email };
      if (await registrationExists(transaction, registration)) throw googleSignInRequired();

      const user = await createRegisteredUser(transaction, { ...input, email: claims.email, passwordHash: null });
      await transaction.oAuthIdentity.create({ data: { ...identity, userId: user.id } });
      await transaction.welcomeEmailEvent.create({
        data: { userId: user.id, status: 'PENDING', nextAttemptAt: new Date() }
      });
      return { user, returnTo: sanitizeReturnTo(pending.returnTo) };
    });
  } catch (error) {
    // Recheck committed rows after a unique constraint aborts the provisioning transaction.
    if (error?.code === 'P2002' && registration && await registrationExists(database, registration)) {
      throw googleSignInRequired();
    }
    throw error;
  }
}

module.exports = { registrationFields, createRegisteredUser, publicUser, completeGoogleRegistration };
