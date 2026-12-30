import { createContext, useContext } from 'react';
import type { Asset } from '@conflux/shared';

/** The asset library, shared by the 3D models tab and every appearance editor on the page. */
export interface AssetLibrary {
  assets: Asset[];
  loading: boolean;
  /** Why the library could not be read, when it could not. */
  error: string | undefined;
  reload: () => Promise<void>;
  /** Pre-checks the file, uploads it and refreshes the library. Rejects with a message meant for the user. */
  upload: (file: File, name?: string) => Promise<Asset>;
}

export const AssetLibraryContext = createContext<AssetLibrary>({
  assets: [],
  loading: false,
  error: undefined,
  reload: async () => {},
  upload: async () => {
    throw new Error('The asset library is not available here.');
  },
});

export const useAssetLibrary = (): AssetLibrary => useContext(AssetLibraryContext);
