const { z } = require('zod');

const maxSkillNames = 100;
const normalizeSkillName = (name) => name.normalize('NFC').trim().replace(/\s+/gu, ' ');
const skillNameKey = (name) => normalizeSkillName(name).toLocaleLowerCase('vi-VN');
const skillNameMessage = 'Nhập tên kỹ năng hợp lệ, tối đa 100 ký tự.';
const skillNamesSchema = z.array(z.string().max(512, skillNameMessage)
  .transform(normalizeSkillName)
  .refine((name) => [...name].length <= 100 && /[\p{L}\p{N}]/u.test(name)
    && /^[\p{L}\p{M}\p{N} ._+/#&()'’-]+$/u.test(name), skillNameMessage))
  .max(maxSkillNames).optional();

async function resolveSkillNames(transaction, names) {
  const byKey = new Map();
  for (const name of names) {
    const key = skillNameKey(name);
    if (!byKey.has(key)) byKey.set(key, name);
  }
  if (!byKey.size) return new Map();

  const sorted = [...byKey.entries()].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  await transaction.skill.createMany({
    data: sorted.map(([, name]) => ({ name })),
    skipDuplicates: true
  });

  const ids = new Map();
  for (const [key, name] of sorted) {
    // The existing unique index handles collation equivalents and concurrent inserts.
    const skill = await transaction.skill.findUniqueOrThrow({ where: { name }, select: { id: true } });
    ids.set(key, skill.id);
  }
  return ids;
}

module.exports = { maxSkillNames, normalizeSkillName, skillNameKey, skillNamesSchema, resolveSkillNames };
