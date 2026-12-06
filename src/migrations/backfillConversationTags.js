const ConversationJob = require('../models/ConversationJob');
const Project = require('../models/Project');
const { usableTagIdsForUserId } = require('../services/tagAccess');
const { logFields } = require('../utils/logError');

/**
 * projectId 가 있고 tags 가 비어 있는 대화에 그 프로젝트의 태그를 채운다 (#397 후속 — 태그로 거르는 목록에 옛 대화가 나오게).
 *
 * 다는 태그는 다른 자리와 같은 규칙으로 푼다 (#1428, services/tagAccess): **대화 주인이 지금 그 프로젝트를 읽을 수 있을 때만** 단다.
 * 대화에 적힌 projectId 는 그 대화를 만든 요청이 적어 보낸 값이라, 그것만으로는 주인이 그 프로젝트를 읽을 수 있다는 뜻이 아니다.
 * 기동할 때마다 돈다. 달지 못한 대화는 대상으로 남고 다음 기동 때 다시 본다.
 */
async function backfillConversationTags() {
  const targets = await ConversationJob.find({
    projectId: { $ne: null, $exists: true },
    $or: [{ tags: { $exists: false } }, { tags: { $size: 0 } }],
  }).select('_id userId projectId').lean();

  const projectIds = [...new Set(targets.map((conv) => String(conv.projectId)))];
  const projects = projectIds.length > 0 ? await Project.find({ _id: { $in: projectIds } }).select('_id tagId').lean() : [];
  const tagByProject = new Map(projects.filter((project) => project.tagId).map((project) => [String(project._id), project.tagId]));

  // 주인과 프로젝트가 같은 대화는 한 번만 푼다
  const groups = new Map();
  let noProjectTag = 0;
  for (const conv of targets) {
    const tagId = tagByProject.get(String(conv.projectId));
    if (!tagId) { noProjectTag += 1; continue; }   // 프로젝트가 지워졌다
    const key = `${conv.userId}:${conv.projectId}`;
    if (!groups.has(key)) groups.set(key, { userId: conv.userId, tagId, ids: [] });
    groups.get(key).ids.push(conv._id);
  }

  let tagged = 0;
  let notUsable = 0;
  for (const group of groups.values()) {
    const usable = await usableTagIdsForUserId(group.userId, [group.tagId], 'conversation tag backfill');
    if (usable.length === 0) { notUsable += group.ids.length; continue; }
    await ConversationJob.updateMany({ _id: { $in: group.ids } }, { $set: { tags: usable } });
    tagged += group.ids.length;
  }
  // 대상이 없어도 한 줄 남긴다 — 돌지 않은 것과 구분한다
  console.log(`[Migration] ConversationJob tags backfill: ${logFields({ candidates: targets.length, tagged, notUsable, noProjectTag })}`);
}

module.exports = backfillConversationTags;
