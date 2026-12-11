import { remote, type RemoteModel } from '@emdash/wire/state';
import { useRemoteModelState } from '@core/primitives/wire/browser/use-remote-model-state';
import { dictationContract, type DictationStatus } from '../api/contract';
import { getDictationClient } from './client';

type StatusRemote = RemoteModel<typeof dictationContract.status>;

let statusRemote: Promise<StatusRemote> | undefined;

function getStatusRemote(): Promise<StatusRemote> {
  statusRemote ??= getDictationClient().then((client) =>
    remote(dictationContract.status, client.status, { lingerMs: 15_000 })
  );
  return statusRemote;
}

const KEY = {};

/** Whether the helper and the model are there; `undefined` until the first value arrives. */
export function useDictationStatus(): DictationStatus | undefined {
  return useRemoteModelState(dictationContract.status, getStatusRemote, KEY, 'value').value;
}
