import type { Contract, ContractImpl } from '@emdash/wire/rpc';
import { expose } from '@emdash/wire/state';
import { dictationContract } from '../api/contract';
import type { DictationService } from './dictation-service';

type DefinitionsOf<TContract> = TContract extends Contract<infer Defs> ? Defs : never;

/** Serves the dictation contract from the service; its status cell is the live model. */
export function createDictationWireController(options: { service: DictationService }): {
  impl: ContractImpl<DefinitionsOf<typeof dictationContract>>;
  dispose(): Promise<void>;
} {
  const { service } = options;
  const statusProvider = expose(dictationContract.status, { value: service.status });
  return {
    impl: {
      status: statusProvider,
      check: async () => ({ success: true as const, data: await service.check() }),
      downloadModel: async () => {
        const result = await service.downloadModel();
        return result.success ? { success: true, data: {} } : result;
      },
      transcribe: ({ wavBase64, prompt }) =>
        service
          .transcribe(wavBase64, prompt)
          .then((result) =>
            result.success ? { success: true as const, data: { segments: result.data } } : result
          ),
    },
    async dispose() {
      await statusProvider.dispose();
      await service.dispose();
    },
  };
}
