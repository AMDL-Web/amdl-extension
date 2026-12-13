import type { DeviceProfileFile, StoreSessionFile } from "amcore-hiro-ts";

const UINT64_MAX_DECIMAL = "18446744073709551615";
const UINT64_MAX_PLACEHOLDER = "__AMDL_RAW_UINT64_MAX__";

function isStoreUint64MaxProfile(profile: unknown): boolean {
  if (profile === 0x33) return true;
  if (typeof profile === "string") {
    const trimmed = profile.trim().toLowerCase();
    return trimmed === "0xffffffffffffffff" || trimmed === UINT64_MAX_DECIMAL;
  }
  return false;
}

/**
 * Serializes an exported account bundle so `device.state.profile` is emitted as
 * the exact JSON uint64 integer `18446744073709551615` expected by Hiro and
 * AMDL (avoiding JS float64 precision loss while staying backward compatible).
 */
export function serializeAccountExportBundle(bundle: {
  username?: string;
  device: DeviceProfileFile;
  session: StoreSessionFile;
}): string {
  const needsRawProfile = isStoreUint64MaxProfile(bundle.device?.state?.profile);
  const payload = needsRawProfile
    ? {
        ...bundle,
        device: {
          ...bundle.device,
          state: {
            ...bundle.device.state,
            profile: UINT64_MAX_PLACEHOLDER,
          },
        },
      }
    : bundle;
  const json = JSON.stringify(payload, null, 2);
  return needsRawProfile
    ? json.replace(`"${UINT64_MAX_PLACEHOLDER}"`, UINT64_MAX_DECIMAL)
    : json;
}
