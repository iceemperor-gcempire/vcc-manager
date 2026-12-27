import React from 'react';
import {
  TextField,
  FormControl,
  FormControlLabel,
  FormHelperText,
  InputLabel,
  Select,
  MenuItem,
  Switch,
  useMediaQuery,
} from '@mui/material';
import { Controller } from 'react-hook-form';
import MetadataFieldInput from './MetadataFieldInput';

/**
 * customField 공용 렌더러 (#711 R2).
 *
 * 이미지 실행(ImageGeneration)·텍스트 실행(PromptGeneratorPanel)·편집기 라이브 프리뷰가
 * 각자 필드 렌더를 재구현하면서 "편집기에서 정의한 필드가 실행에서 다르게 보이거나
 * 아예 안 보이는" drift 가 누적됐다 (boolean 이 TextField 로 렌더, number 미렌더,
 * required 미강제 등 — #440 전면 재검토). 이 컴포넌트가 단일 소스.
 *
 * - string / number / select / boolean / baseModel / lora 를 처리
 * - image 타입은 컨텍스트별 업로드 플로우(참조 이미지 vs 비전 첨부)가 달라 호출부가 렌더
 * - required 는 react-hook-form rules 로 일관 강제 (에러 메시지 = "{표시명}을(를) 입력/선택해주세요")
 * - preview 모드: 폼 없이 disabled 로 동일 UI 렌더 — 프리뷰가 정의상 실행과 같은 모습
 */

// 텍스트 필드는 기본적으로 여러 줄을 받는다 (#816).
// 예전에는 이름에 'prompt' 가 들어갈 때만 멀티라인이라, lyrics 처럼 긴 글이 들어오는
// 필드가 한 줄짜리로 나왔다. 짧게 쓰고 싶으면 그냥 짧게 쓰면 되지만, 그 반대는 불가능하다.
const isPromptLike = (field) => (field.name || '').includes('prompt');

function requiredMessage(field) {
  const verb = ['select', 'baseModel', 'lora', 'boolean'].includes(field.type) ? '선택' : '입력';
  return `${field.label}을(를) ${verb}해주세요`;
}

function SelectField({ field, value, onChange, error, size, disabled }) {
  // 터치 화면은 확대나 키보드 전환 시 보이는 영역이 달라진다. 목록 위치는 기기 선택기에 맡긴다.
  const native = useMediaQuery('(pointer: coarse)');
  const Option = native ? 'option' : MenuItem;
  const id = React.useId();
  const options = field.options ?? [];
  // 선택값이 없을 때 native select가 첫 항목을 선택한 것처럼 보이지 않게 한다.
  const missing = native && !options.some((option) => option.value === value);

  return (
    <FormControl fullWidth size={size} error={!!error} disabled={disabled}>
      <InputLabel id={id} required={field.required}>{field.label}</InputLabel>
      <Select
        native={native}
        labelId={native ? undefined : id}
        inputProps={native ? { 'aria-labelledby': id } : undefined}
        value={missing ? '' : (value ?? '')}
        label={field.label}
        onChange={(e) => onChange(e.target.value)}
      >
        {missing && <option value="" disabled hidden />}
        {options.map((option) => (
          <Option key={option.value} value={option.value}>{option.key}</Option>
        ))}
      </Select>
      {(error?.message || field.description) && (
        <FormHelperText>{error?.message || field.description}</FormHelperText>
      )}
    </FormControl>
  );
}

// 실제 입력 UI — 폼 유무와 무관한 표현 계층. react-hook-form 없이 값/onChange 로 그리는 곳(작업 절차 실행, #953)도 쓴다
export function FieldBody({ field, value, onChange, error, size, disabled, serverId, workboardId, allowedModelTypes }) {
  switch (field.type) {
    case 'number':
      return (
        <TextField
          type="number"
          inputProps={{ step: 'any', min: field.validation?.min, max: field.validation?.max }}
          fullWidth
          size={size}
          label={field.label}
          required={field.required}
          placeholder={field.placeholder}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          error={!!error}
          helperText={error?.message || field.description}
          disabled={disabled}
        />
      );

    case 'select':
      return <SelectField field={field} value={value} onChange={onChange} error={error} size={size} disabled={disabled} />;

    case 'boolean':
      return (
        <FormControl error={!!error} disabled={disabled}>
          <FormControlLabel
            control={
              <Switch
                checked={value === true || value === 'true'}
                onChange={(e) => onChange(e.target.checked)}
              />
            }
            label={field.label}
          />
          {(error?.message || field.description) && (
            <FormHelperText sx={{ mt: -0.5 }}>{error?.message || field.description}</FormHelperText>
          )}
        </FormControl>
      );

    case 'baseModel':
    case 'lora':
      return (
        <MetadataFieldInput
          kind={field.type === 'baseModel' ? 'model' : 'lora'}
          field={field}
          value={value || ''}
          onChange={onChange}
          workboardId={workboardId}
          serverId={serverId}
          allowedModelTypes={field.type === 'baseModel' ? allowedModelTypes : undefined}
          disabled={disabled}
          error={!!error}
          errorMessage={error?.message}
        />
      );

    case 'string':
    default:
      return (
        <TextField
          fullWidth
          size={size}
          label={field.label}
          required={field.required}
          placeholder={field.placeholder}
          multiline
          minRows={isPromptLike(field) ? 3 : 2}
          maxRows={12}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          error={!!error}
          helperText={error?.message || field.description}
          disabled={disabled}
        />
      );
  }
}

function CustomFieldControl({
  field,
  control,
  name,
  size = 'medium',
  serverId,
  workboardId,
  allowedModelTypes,
  preview = false,
  disabled = false,   // 폼 모드에서 조건부 비활성화 (#859 — 무음 영상의 "소리도 참조" 등)
}) {
  // 프리뷰(편집기 "사용자 시점") — 폼 없이 기본값을 disabled 로 표시
  if (preview || !control) {
    return (
      <FieldBody
        field={field}
        value={field.defaultValue ?? (field.type === 'boolean' ? false : '')}
        onChange={() => {}}
        size={size}
        disabled
        serverId={serverId}
        workboardId={workboardId}
        allowedModelTypes={allowedModelTypes}
      />
    );
  }

  const defaultValue =
    field.type === 'boolean'
      ? (field.defaultValue === true || field.defaultValue === 'true')
      : field.type === 'select'
        ? (field.defaultValue || field.options?.[0]?.value || '')
        : (field.defaultValue || '');

  return (
    <Controller
      name={name || field.name}
      control={control}
      defaultValue={defaultValue}
      rules={{
        required: field.required ? requiredMessage(field) : false,
        // boolean 필수는 "켜짐 강제"가 아니라 "값 존재"라 rules 미적용 (Switch 는 항상 값 보유)
        ...(field.type === 'boolean' ? { required: false } : {}),
      }}
      render={({ field: formField, fieldState }) => (
        <FieldBody
          field={field}
          value={formField.value}
          onChange={formField.onChange}
          error={fieldState.error}
          size={size}
          disabled={disabled}
          serverId={serverId}
          workboardId={workboardId}
          allowedModelTypes={allowedModelTypes}
        />
      )}
    />
  );
}

export default CustomFieldControl;
