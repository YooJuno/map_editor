export type MapInfo = Record<string, unknown>;
export const MAX_INFO_BYTES = 256 * 1024;

export function jsonObject(value: unknown): MapInfo | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as MapInfo)
    : undefined;
}

export function decodeMapInfo(bytes: Uint8Array): MapInfo {
  if (bytes.length > MAX_INFO_BYTES) throw Error('metadata.json exceeds 256 KiB.');
  try {
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const info = jsonObject(
      JSON.parse(json, (_key, value: unknown) => {
        if (typeof value === 'number' && !Number.isFinite(value))
          throw Error('Invalid metadata number');
        return value;
      }),
    );
    if (info) return info;
  } catch {}
  throw Error('metadata.json must contain a valid JSON object.');
}

export function encodeMapInfo(info: MapInfo) {
  const encoder = new TextEncoder();
  const formatted = encoder.encode(JSON.stringify(info, null, 2) + '\n');
  if (formatted.length <= MAX_INFO_BYTES) return formatted;
  const bytes = encoder.encode(JSON.stringify(info));
  if (bytes.length > MAX_INFO_BYTES) throw Error('metadata.json exceeds 256 KiB.');
  return bytes;
}
