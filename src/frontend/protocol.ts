/**
 * The one place the frontend reaches into the shared protocol modules
 * (`src/shared/gliff/handshake.ts` and `messages.ts`, see the function
 * contracts at the end of `types.ts`). The player gets them as a
 * `ProtocolApi` value so it can be tested with stand-ins.
 */

import { createClientSession } from "../shared/gliff/handshake.js";
import {
  classifyGliffError,
  encodeClientFrame,
} from "../shared/gliff/messages.js";
import type {
  ClassifyGliffError,
  CreateClientSession,
  EncodeClientFrame,
} from "../shared/gliff/types.js";

export interface ProtocolApi {
  createClientSession: CreateClientSession;
  encodeClientFrame: EncodeClientFrame;
  classifyGliffError: ClassifyGliffError;
}

export const protocol: ProtocolApi = {
  createClientSession,
  encodeClientFrame,
  classifyGliffError,
};
