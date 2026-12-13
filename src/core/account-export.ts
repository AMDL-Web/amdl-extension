import type { DeviceProfileFile, StoreSessionFile } from "amcore-hiro-ts";

const UINT64_MAX_HEX = "0xffffffffffffffff";
const UINT64_MAX_DECIMAL = "18446744073709551615";
// JSON.parse rounds 18446744073709551615 (2^64 - 1) to 18446744073709552000 (2^64).
const UINT64_MAX_ROUNDED_FLOAT = 18446744073709552000;
const UINT64_MAX_PLACEHOLDER = "__AMDL_RAW_UINT64_MAX__";

function isStoreUint64MaxProfile(profile: unknown): boolean {
  if (profile === 0x33 || profile === UINT64_MAX_ROUNDED_FLOAT || profile === -1) {
    return true;
  }
  if (typeof profile === "string") {
    const trimmed = profile.trim().toLowerCase();
    return (
      trimmed === UINT64_MAX_HEX ||
      trimmed === UINT64_MAX_DECIMAL ||
      trimmed === "-1"
    );
  }
  return false;
}

/**
 * Normalizes a parsed DeviceProfileFile so Store ADI `state.profile` is always
 * stored losslessly as `"0xffffffffffffffff"` in memory/IndexedDB.
 */
export function normalizeImportedDeviceProfile(
  device: DeviceProfileFile,
): DeviceProfileFile {
  if (!device?.state || !isStoreUint64MaxProfile(device.state.profile)) {
    return device;
  }
  return {
    ...device,
    state: {
      ...device.state,
      profile: UINT64_MAX_HEX,
    },
  };
}

/**
 * Parses an imported account bundle or standalone `device.json` while preserving
 * exact `uint64` max (`18446744073709551615`) in `state.profile` as `"0xffffffffffffffff"`
 * before IEEE-754 float64 rounding can turn it into `18446744073709552000`.
 */
export function parseAccountImportJson(rawText: string): Record<string, unknown> {
  const parsed = JSON.parse(rawText, (key, value, context?: { source?: string }) => {
    if (key === "profile") {
      if (context?.source?.trim() === UINT64_MAX_DECIMAL) {
        return UINT64_MAX_HEX;
      }
      if (isStoreUint64MaxProfile(value)) {
        return UINT64_MAX_HEX;
      }
    }
    return value;
  }) as Record<string, unknown>;
  return parsed;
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
