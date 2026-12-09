// The server caps WS messages at 1 MB. 8192 UTF-16 units stay below 64 KB even if every char is JSON-escaped (max 6 bytes).
const CHUNK = 8192;
export function chunks(s: string) {
  const out: string[] = [];
  for (let i = 0; i < s.length; ) {
    let end = Math.min(i + CHUNK, s.length);
    const c = s.charCodeAt(end - 1);
    if (end < s.length && c >= 0xd800 && c <= 0xdbff) end--; // keep surrogate pairs together
    out.push(s.slice(i, end));
    i = end;
  }
  return out;
}
