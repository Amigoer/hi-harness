import type { PetCatalog, PetCatalogItem } from '@hh/contracts';
import { client } from './chat-client.js';
import { desktopIdentity } from './account-client.js';

export interface PetState {
  scale?: number;
  labelAutoHide?: boolean;
  catalog?: PetCatalog;
  currentPetId: string | null;
  currentContentDigest: string | null;
  desiredPetId: string | null;
  selectionRevision: string;
  notice: string;
}
export function petAssetURL(item: PetCatalogItem, path = item.definition!.atlas) {
  return `${window.webkit?.messageHandlers?.hh ? 'hh://app' : ''}/hh-pets/${desktopIdentity()}/${item.id}/${item.version}/${item.contentDigest}/${path}`;
}
export async function readPetState(refresh = true): Promise<PetState> {
  const native = window.webkit?.messageHandlers?.hh;
  if (native)
    return (await native.postMessage({
      method: 'petState',
      refresh,
      identity: desktopIdentity(),
    })) as PetState;
  const catalog = await client.pets();
  const item = catalog.items.find((item) => item.id === catalog.defaultPetId);
  return {
    catalog,
    currentPetId: item?.id ?? null,
    currentContentDigest: item?.contentDigest ?? null,
    desiredPetId: null,
    selectionRevision: '',
    notice: '',
  };
}
