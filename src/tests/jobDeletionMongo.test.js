// #1380 격리된 MongoDB에서만 실행한다. 예: JOB_DELETE_TEST_MONGO_HOST=db pnpm exec jest --runInBand jobDeletionMongo
// 앱의 DB 설정을 사용하지 않는다. 매번 새 DB와 임시 파일만 만들고 그 범위만 정리한다.
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');

const host = process.env.JOB_DELETE_TEST_MONGO_HOST;
(host ? describe : describe.skip)('기존 결과물 보존 (MongoDB)', () => {
  const id = () => new mongoose.Types.ObjectId();
  const database = 'test_job_delete_' + id();
  let dir;
  beforeAll(async () => {
    if (!/^[a-zA-Z0-9.-]+$/.test(host)) throw new Error('Expected a test MongoDB hostname');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-delete-'));
    await mongoose.connect(`mongodb://${host}:27017/${database}`, { autoIndex: false, serverSelectionTimeoutMS: 3000 });
  });
  afterAll(async () => {
    try {
      if (mongoose.connection.db?.databaseName === database) await mongoose.connection.db.dropDatabase();
    } finally {
      await mongoose.disconnect();
      if (dir) fs.rmSync(dir, { recursive: true });
    }
  });

  test.each(['delete', 'detach', 'sequence'])('%s 이후 세 종류의 문서와 파일 재조회', async (mode) => {
    const deleteContent = mode === 'delete';
    const { deleteJobById, deleteSequenceRunById } = require('../services/historyDeletion');
    const Job = require('../models/ImageGenerationJob');
    const jobId = id();
    const userId = id();
    const job = { _id: jobId, userId, status: 'completed' };
    const checks = [];
    for (const kind of ['Image', 'Video', 'Audio']) {
      const Model = require('../models/Generated' + kind);
      // 정상, 다른 소유자, 다른 작업, 옛 자료(누락 및 null), 소유자 없음, 목록 밖 정상 자료
      const rows = [{}, { userId: id() }, { jobId: id() }, { jobId: undefined }, { jobId: null }, { userId: null }, {}]
        .map((diff) => {
          const row = { _id: id(), userId, jobId, path: path.join(dir, String(id())), tags: ['test'],
            metadata: { empty: '', flag: false, n: 0 }, ...diff };
          if (row.jobId === undefined) delete row.jobId;
          fs.writeFileSync(row.path, String(row._id));
          return row;
        });
      await Model.collection.insertMany(rows);
      // 정상 ID 중복과 존재하지 않는 참조도 섞는다.
      job['result' + kind + 's'] = [...rows.slice(0, -1).map(row => row._id), rows[0]._id, id()];
      checks.push({ Model, rows });
    }
    if (mode === 'sequence') {
      job.sequenceRunId = id();
      await require('../models/SequenceRun').collection.insertOne({ _id: job.sequenceRunId, userId, status: 'completed' });
    }
    await Job.collection.insertOne(job);
    if (mode === 'sequence') {
      const result = await deleteSequenceRunById(job.sequenceRunId, { _id: userId });
      expect(result).toMatchObject({ ok: true, deletedImageJobs: 1 });
      expect(result.partial).toBeFalsy();
    } else {
      const result = await deleteJobById(jobId, { _id: userId }, { deleteContent });
      const n = deleteContent ? 1 : 0;
      expect(result).toMatchObject({ status: 'deleted', deletedImagesCount: n, deletedVideosCount: n, deletedAudiosCount: n });
    }
    expect(await Job.findById(jobId)).toBeNull();
    for (const { Model, rows } of checks) {
      for (const [index, row] of rows.entries()) {
        const actual = await Model.collection.findOne({ _id: row._id });
        if (index === 0 && deleteContent) {
          expect(actual).toBeNull();
          expect(fs.existsSync(row.path)).toBe(false);
          continue;
        }
        const expected = { ...row };
        if (index === 0) {
          delete expected.jobId;
          delete actual.updatedAt; // 정상 연결 해제 시 Mongoose가 갱신한다.
        }
        expect(actual).toEqual(expected);
        expect(fs.readFileSync(row.path, 'utf8')).toBe(String(row._id));
      }
    }
  });
});
