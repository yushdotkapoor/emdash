import type { ContractClient } from '@emdash/wire/rpc';
import { dictationContract, dictationDomain } from '@core/features/dictation/api/contract';
import { domainClient } from '@core/primitives/wire/browser/connection';

export type DictationRpcClient = ContractClient<typeof dictationContract>;

export function getDictationClient(): Promise<DictationRpcClient> {
  return domainClient<DictationRpcClient>(dictationDomain, dictationContract);
}
