import type { Platform } from '../ports'

import {
  createWebLifecycle,
  createWebNetwork,
  createWebShare,
  webDeepLinks,
  webDocumentViewer,
  webHaptics,
  webPush,
} from './browserPorts'
import { createWebFilePicker, webCamera } from './filePicker'
import { createWebStorageAdapters } from './secureStorage'

export function createWebPlatform(): Platform {
  // Storage della sessione e porta diagnostica condividono la stessa memoria di ripiego (G.14).
  const { secureStorage, storageDiagnostics } = createWebStorageAdapters()
  return {
    info: { name: 'web', isNative: false },
    secureStorage,
    storageDiagnostics,
    push: webPush,
    filePicker: createWebFilePicker(),
    camera: webCamera,
    documentViewer: webDocumentViewer,
    deepLinks: webDeepLinks,
    lifecycle: createWebLifecycle(),
    haptics: webHaptics,
    share: createWebShare(),
    network: createWebNetwork(),
  }
}
