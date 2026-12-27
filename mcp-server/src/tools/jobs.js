import { z } from 'zod';
import { buildTextInputData } from '../utils/textInput.js';
import { applyBaseModel, findBaseModelField } from '../utils/baseModel.js';
import { activeFields, fillFieldDefaults } from '../utils/fieldDefaults.js';
import { applyImageSize, findImageSizeField, matchSizeOption } from '../utils/imageSize.js';
import { errorMessage, logFields, val } from '../utils/logError.js';

/**
 * Register job-related tools on the MCP server.
 *
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @param {(path: string, options?: object) => Promise<any>} apiRequest
 */
export function registerJobTools(server, apiRequest) {
  const projectId = z.string().regex(/^[a-f0-9]{24}$/i).optional().describe('Optional destination project ID from list_projects. Adds its tag to the job and results.');

  // ── generate ───────────────────────────────────────────────────────
  server.tool(
    'generate',
    'Generate an image, video or audio using a workboard (for text workboards use generate_text). Call get_workboard first to see available options. Fields you omit use the workboard defaults (like the web form), so usually only the prompt and any image fields are needed. Select fields in additionalParams accept the option key (display name) or value — mapping is handled automatically.',
    {
      projectId,
      workboardId: z.string().describe('Workboard ID (get from list_workboards)'),
      prompt: z.string().describe('Generation prompt text. Sent as is — if get_workboard shows a defaultPrompt (quality tags the model provider recommends), prepend it yourself when you want it'),
      aiModel: z.string().optional().describe('Base model file path, exactly as get_workboard baseModel shows it (default / options). Omit to use the workboard default. Must be inside baseModel.allowedFolders when set'),
      negativePrompt: z.string().optional().describe('Negative prompt. Omit to use the workboard default (get_workboard defaultNegativePrompt); send an empty string for none'),
      imageSize: z.string().optional().describe('Legacy top-level image size (an option value or display name). It is placed into the workboard size field (image_size). Prefer setting that field in additionalParams (see get_workboard additionalFields) — a value given there wins'),
      stylePreset: z.string().optional().describe('Style preset name'),
      upscaleMethod: z.string().optional().describe('Upscale method name'),
      seed: z.coerce.number().int().optional().describe('Specific seed number'),
      randomSeed: z.boolean().optional().default(true).describe('Use random seed (default true)'),
      additionalParams: z.record(z.union([z.string(), z.number(), z.boolean()])).optional()
        .describe('Additional parameters as key-value pairs (field name → value)'),
    },
    async (params) => {
      try {
        // Fetch workboard to map select values to {key, value} format
        const wbData = await apiRequest(`/workboards/${params.workboardId}`);
        const wb = wbData.workboard;

        // 텍스트 작업판은 작업 큐가 아니라 generate_text 로 돈다 (#1015) — 작업을 만들어 3초 뒤 실패시키지 않는다
        if (wb.outputFormat === 'text') return textWorkboardError(wb);

        // Helper: match select option by key (display name) first, then by value (path)
        const matchOption = (options, input) => {
          if (!options || !input) return null;
          return options.find((o) => o.key === input) || options.find((o) => o.value === input);
        };

        // Map imageSize
        let imageSize = params.imageSize;
        if (params.imageSize && wb.baseInputFields?.imageSizes) {
          const sizeOption = matchOption(wb.baseInputFields.imageSizes, params.imageSize);
          if (sizeOption) {
            imageSize = { key: sizeOption.key, value: sizeOption.value };
          }
        }

        // Map stylePreset
        let stylePreset = params.stylePreset;
        if (params.stylePreset && wb.baseInputFields?.stylePresets) {
          const presetOption = matchOption(wb.baseInputFields.stylePresets, params.stylePreset);
          if (presetOption) {
            stylePreset = { key: presetOption.key, value: presetOption.value };
          }
        }

        // Map upscaleMethod
        let upscaleMethod = params.upscaleMethod;
        if (params.upscaleMethod && wb.baseInputFields?.upscaleMethods) {
          const upscaleOption = matchOption(wb.baseInputFields.upscaleMethods, params.upscaleMethod);
          if (upscaleOption) {
            upscaleMethod = { key: upscaleOption.key, value: upscaleOption.value };
          }
        }

        // Map additionalParams (select fields match by key or value, image fields need { imageId } format)
        let additionalParams = params.additionalParams || {};
        if (Object.keys(additionalParams).length > 0 && wb.additionalInputFields) {
          const mapped = { ...additionalParams };
          for (const field of wb.additionalInputFields) {
            const val = additionalParams[field.name];
            if (val !== undefined && field.type === 'select' && field.options) {
              const option = matchOption(field.options, String(val));
              if (option) {
                mapped[field.name] = { key: option.key, value: option.value };
              }
            }
            if (val !== undefined && field.type === 'image') {
              mapped[field.name] = { imageId: String(val) };
            }
          }
          additionalParams = mapped;
        }

        // 베이스 모델 (#1088) — aiModel 을 판의 베이스 모델 칸에 넣는다. 안 주면 아래에서 칸 기본값으로 채운다
        const model = applyBaseModel(wb, additionalParams, params.aiModel);
        // 나머지 칸의 기본값 (#1088) — 웹 화면이 판을 열 때 미리 채우는 것과 같다. 필수 칸 검사보다 먼저 해야
        // 배포 판의 필수 칸(모델·크기·업스케일 등)이 "빠졌다" 로 막히지 않는다
        // 크기 (#1290) — top-level imageSize 를 판의 크기 칸에 넣는다. 기본값을 채운 뒤에 하면 칸이 이미 차 있어
        // 요청한 크기가 판 기본 크기에 밀린다
        const size = applyImageSize(wb, model.additionalParams, imageSize);
        const defaults = fillFieldDefaults(wb, size.additionalParams);
        additionalParams = defaults.additionalParams;
        const warnings = [...model.warnings, ...size.warnings];

        // Validate required additionalFields (#136)
        if (wb.additionalInputFields) {
          const missingFields = activeFields(wb, additionalParams)
            .filter((field) => field.required && (additionalParams[field.name] === undefined || additionalParams[field.name] === ''));
          if (missingFields.length > 0) {
            const missing = missingFields.map((field) => `${field.name} ("${field.label}")`);
            // 모델 칸이 비는 건 기본값 없는 판에서 aiModel 을 안 줬을 때뿐이다 — aiModel 로 넣으라고 알린다
            const modelField = findBaseModelField(wb);
            const modelHint = modelField && missingFields.some((f) => f.name === modelField.name)
              ? ` This workboard has no default base model — pass aiModel (see get_workboard baseModel).`
              : '';
            return {
              content: [{
                type: 'text',
                text: JSON.stringify({
                  error: `Missing required additional parameters: ${missing.join(', ')}. Use additionalParams to provide them. Check get_workboard for available options.${modelHint}`,
                }, null, 2),
              }],
              isError: true,
            };
          }
        }

        const payload = {
          workboardId: params.workboardId,
          ...(params.projectId && { projectId: params.projectId }),
          prompt: params.prompt,
          aiModel: model.aiModel,
          negativePrompt: params.negativePrompt,
          imageSize: size.imageSize,
          stylePreset,
          upscaleMethod,
          additionalParams,
          seed: params.seed,
          randomSeed: params.randomSeed ?? true,
        };

        const data = await apiRequest('/jobs/generate', {
          method: 'POST',
          body: payload,
        });

        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              jobId: data.job.id,
              status: data.job.status,
              message: data.message,
              // 호출자가 안 준 칸 중 판 기본값으로 채운 것 (#1088)
              ...(defaults.filled.length > 0 ? { defaultsUsed: defaults.filled } : {}),
              ...(warnings.length > 0 ? { warnings } : {}),
            }, null, 2),
          }],
        };
      } catch (error) {
        console.error(`[MCP] generate failed: ${errorMessage(error)}`);
        throw error;
      }
    },
  );

  // ── generate_text ──────────────────────────────────────────────────
  // 텍스트 작업판 (#1015). 웹 화면과 같은 /jobs/generate-prompt 를 부르고 결과를 바로 돌려준다.
  server.tool(
    'generate_text',
    'Run a text workboard (outputFormat "text" — chat / prompt writer LLM boards) and return the generated text directly. Attach images with imageIds (upload_image first) when the workboard has an image field. Pass conversationId from a previous result to continue the same conversation. Field defaults from the workboard are applied automatically. Local LLMs can take minutes.',
    {
      workboardId: z.string().describe('Text workboard ID (list_workboards with outputFormat "text")'),
      prompt: z.string().describe('User message'),
      imageIds: z.array(z.string()).optional().describe('Image IDs from upload_image (vision models; up to the workboard image field limit)'),
      model: z.string().optional().describe('Model ID to use instead of the workboard default'),
      conversationId: z.string().optional().describe('Continue this conversation (from a previous generate_text result)'),
      projectId,
      targetWorkboardId: z.string().optional().describe('Image/video workboard the text will be used as a prompt for. Its AI prompt instructions (promptGeneratorInstructions) are added to the system prompt, same as the web "AI 프롬프트 생성" — use this to write a prompt in the format that workboard expects. Ignored when continuing a conversation.'),
      additionalParams: z.record(z.union([z.string(), z.number(), z.boolean()])).optional()
        .describe('Other workboard fields (field name → value), e.g. system_prompt, temperature'),
    },
    async (params) => {
      const wbData = await apiRequest(`/workboards/${params.workboardId}`);
      const wb = wbData.workboard;
      if (wb.outputFormat !== 'text') {
        return errorResult(`"${wb.name}" 은 텍스트 작업판이 아닙니다 (outputFormat=${wb.outputFormat}). generate 를 쓰세요.`);
      }

      let inputData;
      try {
        inputData = buildTextInputData(wb, params);
      } catch (error) {
        return errorResult(error.message);
      }

      const data = await apiRequest('/jobs/generate-prompt', {
        method: 'POST',
        // 대상 판 지침 (#1109, #1212) — 백엔드가 접근 검사 후 [대상 작업판 지침] 층으로 넣는다. 이어가기에는 쓰이지 않는다
        body: { workboardId: params.workboardId, inputData, conversationId: params.conversationId, targetWorkboardId: params.targetWorkboardId },
      });

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            result: data.result,
            conversationId: data.conversationId,
            model: data.model,
            usage: data.usage,
          }, null, 2),
        }],
      };
    },
  );

  // ── continue_job ──────────────────────────────────────────────────
  server.tool(
    'continue_job',
    'Continue a completed/failed job on the same or a different workboard. Automatically matches parameters (prompt, aiModel, imageSize, additionalParams) from the original job to the target workboard via smart field matching. You can override any parameter.',
    {
      jobId: z.string().describe('Source job ID to continue from'),
      targetWorkboardId: z.string().optional().describe('Target workboard ID. If omitted, uses the original workboard.'),
      prompt: z.string().optional().describe('Override prompt (uses original if omitted)'),
      negativePrompt: z.string().optional().describe('Override negative prompt'),
      aiModel: z.string().optional().describe('Override the base model file path (see get_workboard baseModel of the target workboard). Omit to keep the original job\'s model'),
      imageSize: z.string().optional().describe('Override image size (an option value or display name of the target workboard size field)'),
      seed: z.coerce.number().int().optional().describe('Override seed value'),
      randomSeed: z.boolean().optional().describe('Use random seed (default true)'),
      additionalParams: z.record(z.union([z.string(), z.number(), z.boolean()])).optional()
        .describe('Override additional parameters (only specified keys are overridden, rest are matched from original)'),
    },
    async (params) => {
      try {
        // 1. Fetch original job
        const jobData = await apiRequest(`/jobs/${params.jobId}`);
        const job = jobData.job;
        const inputData = job.inputData || {};

        // Determine target workboard
        const originalWorkboardId = typeof job.workboardId === 'object'
          ? job.workboardId._id : job.workboardId;
        const targetWorkboardId = params.targetWorkboardId || originalWorkboardId;

        // 2. Fetch target workboard
        const wbData = await apiRequest(`/workboards/${targetWorkboardId}`);
        const wb = wbData.workboard;
        if (wb.outputFormat === 'text') return textWorkboardError(wb);

        // Helper: match a select option by key (display name) first, then by value
        const matchSelectValue = (options, inputValue) => {
          if (!options || inputValue === undefined || inputValue === null || inputValue === '') return null;
          // 선택지의 key · value 는 글자다 — 숫자로 준 값(steps: 4)도 맞춘다 (#1163)
          const text = (v) => (v === undefined || v === null ? v : String(v));
          const key = text(typeof inputValue === 'object' ? inputValue.key : inputValue);
          const val = text(typeof inputValue === 'object' ? inputValue.value : inputValue);

          // Match by key (display name) first
          let match = options.find((o) => o.key === key);
          // Fallback: match by value
          if (!match && val) {
            match = options.find((o) => o.value === val);
          }
          return match ? { key: match.key, value: match.value } : null;
        };

        // 3. Smart field matching

        // Image Size — 크기 칸이 있는 판은 아래 additionalParams 뒤에서 칸에 넣는다 (#1290).
        // 칸이 없는 판은 top-level 로 넘긴다: 오버라이드가 먼저, 없으면 원래 작업의 값. 옛 내장 선택지가 있으면 거기에 맞춘다
        const sizeField = findImageSizeField(wb);
        const rawImageSize = params.imageSize || inputData.imageSize;
        let imageSize;
        if (!sizeField && rawImageSize) {
          imageSize = rawImageSize;
          if (wb.baseInputFields?.imageSizes) {
            const first = wb.baseInputFields.imageSizes[0];
            imageSize = matchSelectValue(wb.baseInputFields.imageSizes, rawImageSize)
              || (first ? { key: first.key, value: first.value } : rawImageSize);
          }
        }

        // Style Preset
        let stylePreset;
        if (inputData.stylePreset && wb.baseInputFields?.stylePresets) {
          stylePreset = matchSelectValue(wb.baseInputFields.stylePresets, inputData.stylePreset);
        }

        // Upscale Method
        let upscaleMethod;
        if (inputData.upscaleMethod && wb.baseInputFields?.upscaleMethods) {
          upscaleMethod = matchSelectValue(wb.baseInputFields.upscaleMethods, inputData.upscaleMethod);
        }

        // Additional Params: match from original, then apply overrides
        const additionalParams = {};
        const originalAdditional = inputData.additionalParams || {};
        const overrideAdditional = params.additionalParams || {};

        if (wb.additionalInputFields) {
          for (const field of wb.additionalInputFields) {
            // Check override first, then original
            const overrideVal = overrideAdditional[field.name];
            const originalVal = originalAdditional[field.name];
            const inputVal = overrideVal !== undefined ? overrideVal : originalVal;

            // 크기 칸은 아래에서 따로 정한다 (#1290) — 여기서 기본값으로 떨어뜨리면 imageSize 오버라이드를 가린다
            if (sizeField && field.name === sizeField.name) continue;
            if (inputVal === undefined) continue;

            if (field.type === 'image') {
              // 이미 { imageId } 형식이면 그대로, 문자열이면 변환
              additionalParams[field.name] = typeof inputVal === 'object' && inputVal.imageId
                ? inputVal
                : { imageId: String(inputVal) };
              continue;
            }

            if (field.type === 'select' && field.options) {
              const matched = matchSelectValue(field.options, inputVal);
              if (matched) {
                additionalParams[field.name] = matched;
              } else if (overrideVal !== undefined) {
                // 직접 준 값이 선택지에 없으면 그대로 보낸다 — 서버가 "지원하지 않는 값"으로 거절한다 (#1163).
                // 조용히 기본값으로 바꾸면 요청과 다른 결과가 나온다. generate 와 같은 동작이다
                additionalParams[field.name] = overrideVal;
              } else {
                // 원래 작업에서 물려받은 값이 이 판의 선택지에 없으면 판 기본값으로 돈다 (다른 판으로 이어 갈 때)
                // Fallback to default or first option
                const fallback = field.defaultValue || field.options[0]?.value;
                if (fallback) {
                  const fallbackOption = field.options.find((o) => o.value === fallback);
                  if (fallbackOption) {
                    additionalParams[field.name] = { key: fallbackOption.key, value: fallbackOption.value };
                  }
                }
              }
            } else {
              additionalParams[field.name] = inputVal;
            }
          }
        }

        // 베이스 모델 (#1088) — aiModel 을 주면 원래 작업의 모델 대신 그 값을 칸에 넣는다. 칸 값을 additionalParams 로
        // 직접 덮었으면 그쪽이 우선. 예전에는 없어진 baseInputFields 를 보느라 aiModel 덮어쓰기가 그냥 버려졌다
        const isCrossWorkboard = targetWorkboardId !== originalWorkboardId;
        const modelField = findBaseModelField(wb);
        if (modelField && params.aiModel && overrideAdditional[modelField.name] === undefined) {
          delete additionalParams[modelField.name];
        }
        // 칸이 없는 판(d-ice-all 등)은 top-level aiModel 을 읽는다 — 같은 판으로 이어 갈 때만 원래 값을 넘긴다
        const model = applyBaseModel(
          wb,
          additionalParams,
          params.aiModel ?? (modelField || isCrossWorkboard ? undefined : inputData.aiModel),
        );
        // 크기 (#1290) — 먼저 오는 순서: additionalParams 로 직접 넣은 크기 칸 값 → imageSize 오버라이드 → 원래 작업의 크기.
        // 원래 작업의 크기는 크기 칸(image_size·imageSize)이나 top-level imageSize 어디에 있든 이어받는다.
        // 대상 판의 선택지에 없는 원래 크기는 버리고 판 기본값으로 둔다 (다른 판으로 이어 갈 때)
        const isBlank = (v) => v === undefined || v === null || v === '';
        const sizeParams = { ...model.additionalParams };
        let sizeInput;
        if (sizeField) {
          const explicitSize = overrideAdditional[sizeField.name];
          if (!isBlank(explicitSize)) sizeParams[sizeField.name] = explicitSize;
          if (!isBlank(params.imageSize)) {
            sizeInput = params.imageSize;
          } else if (isBlank(explicitSize)) {
            const inherited = [originalAdditional.image_size, originalAdditional.imageSize, inputData.imageSize]
              .find((v) => !isBlank(v));
            if (!isBlank(inherited) && (sizeField.type !== 'select' || matchSizeOption(sizeField, inherited))) {
              sizeInput = inherited;
            }
          }
        }
        const size = applyImageSize(wb, sizeParams, sizeField ? sizeInput : imageSize);
        imageSize = size.imageSize;
        // 원래 작업에 없던 칸(다른 판으로 이어 갈 때 등)은 그 판의 기본값으로 채운다 — generate 와 같다
        for (const key of Object.keys(additionalParams)) delete additionalParams[key];
        Object.assign(additionalParams, fillFieldDefaults(wb, size.additionalParams).additionalParams);

        // Validate required additionalFields (#136)
        if (wb.additionalInputFields) {
          const missing = activeFields(wb, additionalParams)
            .filter((field) => field.required && (additionalParams[field.name] === undefined || additionalParams[field.name] === ''))
            .map((field) => `${field.name} ("${field.label}")`);
          if (missing.length > 0) {
            return {
              content: [{
                type: 'text',
                text: JSON.stringify({
                  error: `Missing required additional parameters: ${missing.join(', ')}. Use additionalParams to provide them. Check get_workboard for available options.`,
                }, null, 2),
              }],
              isError: true,
            };
          }
        }

        // 4. Build payload
        const prompt = params.prompt || inputData.prompt;
        const negativePrompt = params.negativePrompt !== undefined
          ? params.negativePrompt : inputData.negativePrompt;

        const payload = {
          workboardId: targetWorkboardId,
          ...(params.projectId && { projectId: params.projectId }),
          prompt,
          aiModel: model.aiModel,
          negativePrompt,
          imageSize,
          stylePreset,
          upscaleMethod,
          additionalParams,
          seed: params.seed !== undefined ? params.seed : inputData.seed,
          randomSeed: params.randomSeed ?? true,
          ...(inputData.tags?.length > 0 && { tags: inputData.tags }),
        };

        // 5. Submit new job
        const data = await apiRequest('/jobs/generate', {
          method: 'POST',
          body: payload,
        });

        // 6. Build matching report
        const matchReport = {
          sourceJob: params.jobId,
          sourceWorkboard: job.workboardId?.name || originalWorkboardId,
          targetWorkboard: wb.name,
          crossWorkboard: isCrossWorkboard,
          matchedFields: [],
        };

        if (model.aiModel) matchReport.matchedFields.push(`aiModel: ${model.aiModel}`);
        if (imageSize) matchReport.matchedFields.push(`imageSize: ${typeof imageSize === 'object' ? imageSize.key : imageSize}`);
        if (stylePreset) matchReport.matchedFields.push(`stylePreset: ${stylePreset.key}`);
        if (upscaleMethod) matchReport.matchedFields.push(`upscaleMethod: ${upscaleMethod.key}`);
        Object.keys(additionalParams).forEach((k) => {
          const v = additionalParams[k];
          matchReport.matchedFields.push(`${k}: ${typeof v === 'object' ? v.key : v}`);
        });

        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              jobId: data.job.id,
              status: data.job.status,
              message: data.message,
              matching: matchReport,
              ...(model.warnings.length + size.warnings.length > 0 ? { warnings: [...model.warnings, ...size.warnings] } : {}),
            }, null, 2),
          }],
        };
      } catch (error) {
        console.error(`[MCP] continue_job failed (jobId=${val(params.jobId)}): ${errorMessage(error)}`);
        throw error;
      }
    },
  );

  // ── get_job_status ─────────────────────────────────────────────────
  server.tool(
    'get_job_status',
    'Check the status of a generation job. Poll this after generate to wait for completion.',
    {
      jobId: z.string().describe('Job ID (from generate result)'),
    },
    async ({ jobId }) => {
      const data = await apiRequest(`/jobs/${jobId}`);
      const job = data.job;

      const result = {
        id: job._id,
        status: job.status,
        progress: job.progress,
        prompt: job.inputData?.prompt,
        workboard: job.workboardId?.name || 'Unknown',
        createdAt: job.createdAt,
        completedAt: job.completedAt,
      };

      if (job.status === 'completed') {
        result.resultImages = (job.resultImages || []).map((img) => ({
          id: img._id,
          filename: img.originalName,
          size: img.size,
        }));
        result.resultVideos = (job.resultVideos || []).map((vid) => ({
          id: vid._id,
          filename: vid.originalName,
          size: vid.size,
        }));
        // 오디오 출력 (#805)
        result.resultAudios = (job.resultAudios || []).map((aud) => ({
          id: aud._id,
          filename: aud.originalName,
          size: aud.size,
          duration: aud.metadata?.duration,
        }));
      }

      if (job.status === 'failed') {
        result.error = job.error;
        console.error(`[MCP] Job ${val(jobId)} failed: ${logFields({ error: job.error?.message, code: job.error?.code })}`);
      }

      return {
        content: [{
          type: 'text',
          text: JSON.stringify(result, null, 2),
        }],
      };
    },
  );

  // ── list_jobs ──────────────────────────────────────────────────────
  server.tool(
    'list_jobs',
    'List your generation jobs with optional filtering.',
    {
      status: z.enum(['pending', 'processing', 'completed', 'failed', 'cancelled']).optional()
        .describe('Filter by job status'),
      search: z.string().optional().describe('Search in prompts'),
      page: z.coerce.number().int().positive().optional().describe('Page number (default 1)'),
      limit: z.coerce.number().int().positive().max(50).optional().describe('Items per page (default 10)'),
    },
    async ({ status, search, page, limit }) => {
      const data = await apiRequest('/jobs/my', {
        params: { status, search, page, limit },
      });

      const jobs = data.jobs.map((job) => ({
        id: job._id,
        status: job.status,
        prompt: job.inputData?.prompt?.substring(0, 100) || '',
        workboard: job.workboardId?.name || 'Unknown',
        resultImages: (job.resultImages || []).length,
        resultVideos: (job.resultVideos || []).length,
        resultAudios: (job.resultAudios || []).length,
        createdAt: job.createdAt,
      }));

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            jobs,
            pagination: data.pagination,
          }, null, 2),
        }],
      };
    },
  );
}

function errorResult(message) {
  return { content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }], isError: true };
}

function textWorkboardError(wb) {
  return errorResult(`"${wb.name}" 은 텍스트 작업판입니다. generate 대신 generate_text 를 쓰세요.`);
}
