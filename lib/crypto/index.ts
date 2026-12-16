export {
  encryptText,
  decryptText,
  encryptBytes,
  decryptBytes,
  type EncryptedBlob,
} from "./aes";

export {
  generateRoomKeyBytes,
  saveRoomKey,
  loadRoomKey,
  loadRoomKeyBytes,
  deleteRoomKey,
  listRoomIds,
} from "./roomkey";

export {
  getDeviceIdentity,
  type DeviceIdentity,
} from "./identity";

export {
  wrapForPubkey,
  unwrapForPriv,
  type WrappedKey,
} from "./wrap";

export {
  randomBytes,
  randomIV,
  randomDigits,
  randomPairingSecret,
  splitPairingCode,
  pairingLink,
  pairingCodeFromLink,
  PAIRING_CODE_LENGTH,
  PAIRING_LOCATOR_LENGTH,
  PAIRING_SECRET_LENGTH,
} from "./random";

export { b64encode, b64decode } from "./b64";

export {
  AUTH_TOKEN_BYTES,
  generateAuthToken,
  saveAuthToken,
  loadRoomCredentials,
  deleteAuthToken,
  authHeaders,
} from "./auth-token";

export {
  encryptFile,
  decryptFile,
  decryptFilename,
  type EncryptedFile,
} from "./file";
