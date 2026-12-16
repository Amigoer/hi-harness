/** Keep the match near the first third of a UTF-8 preview. The match offset is UTF-16. */
export function clipMemoryPreview(content: string, center: number, maxBytes: number): string {
  const bytes = Buffer.from(content);
  if (bytes.length <= maxBytes) return content;

  const suffix = '…（全文见路径）';
  const budget = maxBytes - Buffer.byteLength(suffix);
  const anchor = Buffer.byteLength(content.slice(0, center));
  const left = anchor - Math.floor(budget / 3);
  const prefix = left > 0 ? '…' : '';
  const available = budget - Buffer.byteLength(prefix);
  if (available <= 0) return '';

  // Shift back near the end of a note, then move both cuts off UTF-8 continuation bytes.
  let start = Math.max(0, Math.min(left, bytes.length - available));
  while ((bytes[start]! & 0xc0) === 0x80) start++;
  let end = Math.min(bytes.length, start + available);
  while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return prefix + bytes.toString('utf8', start, end) + suffix;
}
