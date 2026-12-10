const ConversationJob = require('../models/ConversationJob');
const Project = require('../models/Project');
const { usableTagIdsForUserId } = require('../services/tagAccess');
const { errorMessage, logFields } = require('../utils/logError');

// 대상 — projectId 가 있고 태그 칸이 없거나 빈 목록인 대화. 찾을 때와 쓸 때 같은 조건을 쓴다
const untagged = () => ({
  projectId: { $ne: null, $exists: true },
  $or: [{ tags: { $exists: false } }, { tags: { $size: 0 } }],
});

/**
 * projectId 가 있고 태그가 없는 대화에 그 프로젝트의 태그를 채운다 (#397 후속 — 태그로 거르는 목록에 옛 대화가 나오게).
 *
 * 다는 태그는 다른 자리와 같은 곳이 판정한다 (#1428, services/tagAccess): **대화 주인이 달 수 있는 태그일 때만** 단다 —
 * 주인의 태그이거나 주인이 지금 읽을 수 있는 프로젝트의 태그. 대화에 적힌 projectId 는 그 대화를 만든 요청이 적어 보낸 값이라,
 * 그것만으로는 주인이 그 프로젝트의 태그를 달 수 있다는 뜻이 아니다.
 *
 * 기동할 때마다 돈다. 달지 못한 대화는 대상으로 남고 다음 기동 때 다시 본다.
 * **이 이관은 기동을 멈추지 않는다** — 채우지 못해도 서비스는 떠야 한다. 이관이 하는 일(읽기 · 판정 · 쓰기 · 집계)이 어디서
 * 실패하든 받아서 끝낸다: 한 묶음이 실패하면 세고 다음 묶음으로 넘어가고, 그 밖의 실패(대상을 읽지 못한다 · 읽은 값을 다루지
 * 못한다)는 세지 않고 한 줄 남기고 끝낸다. 받지 않는 것은 그 로그를 남기는 호출(console) 자체가 던지는 경우 하나다 — 그때는
 * 기동의 다른 로그도 같이 실패한다.
 */
async function backfillConversationTags() {
  try {
    await fillUntagged();
  } catch (error) {
    console.error(`[Migration] ConversationJob tags backfill: 끝까지 돌지 못했다 — 다음 기동 때 다시 본다: ${errorMessage(error)}`);
  }
}

async function fillUntagged() {
  const targets = await ConversationJob.find(untagged()).select('_id userId projectId').lean();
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
    if (!groups.has(key)) groups.set(key, { userId: conv.userId, projectId: conv.projectId, tagId, ids: [] });
    groups.get(key).ids.push(conv._id);
  }

  let tagged = 0;
  let notUsable = 0;
  let changed = 0;
  let failed = 0;
  let firstError = null;
  for (const group of groups.values()) {
    try {
      const usable = await usableTagIdsForUserId(group.userId, [group.tagId], 'conversation tag backfill');
      if (usable.length === 0) { notUsable += group.ids.length; continue; }
      // 찾은 뒤에 달라진 대화(태그가 달렸다 · 주인이나 프로젝트가 바뀌었다 · 지워졌다)는 건드리지 않는다 — 쓰는 조건이 찾은 조건과 같다
      const written = await ConversationJob.updateMany(
        { ...untagged(), _id: { $in: group.ids }, userId: group.userId, projectId: group.projectId },
        { $set: { tags: usable } },
      );
      tagged += written.modifiedCount;
      changed += group.ids.length - written.modifiedCount;
    } catch (error) {
      // 세고 넘어간다 — 이 대화들은 다음 기동 때 다시 본다
      failed += group.ids.length;
      firstError = firstError || error;
    }
  }
  // 대상이 없어도 한 줄 남긴다 — 돌지 않은 것과 구분한다. 다섯 수를 더하면 candidates 다
  console.log(`[Migration] ConversationJob tags backfill: ${logFields({ candidates: targets.length, tagged, notUsable, noProjectTag, changed, failed })}`);
  if (firstError) console.error(`[Migration] ConversationJob tags backfill: 실패한 묶음이 있다 — 첫 오류: ${errorMessage(firstError)}`);
}

module.exports = backfillConversationTags;
