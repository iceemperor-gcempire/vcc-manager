const Workboard = require('../models/Workboard');
const fields = require('../../frontend/src/components/admin/workboardEditor/editorFields.fixture.json');

test('작업판 편집기 왕복 검사에 입력 스키마의 모든 설정이 들어 있다 (#1439)', () => {
  const schema = Workboard.schema.path('additionalInputFields').schema;
  const paths = Object.keys(schema.paths);
  const covered = (path) => fields.some(field => path.split('.').reduce((v, key) => v?.[key], field) !== undefined);
  expect(paths.filter(path => !covered(path))).toEqual([]);
  const original = new Workboard({ additionalInputFields: fields }).toObject();
  const reopened = new Workboard(JSON.parse(JSON.stringify(original))).toObject();
  expect(reopened.additionalInputFields).toMatchObject(fields);
});
