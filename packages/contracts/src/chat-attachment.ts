export function attachmentMarkdown(file: { path: string; name: string; kind: 'file' | 'image' }) {
  const name = file.name.replace(/[\[\]\\]/g, '\\$&');
  const segments = file.path.split('/');
  return (
    (file.kind === 'image' ? '!' : '') +
    '[' +
    name +
    '](<' +
    segments
      .map((part, index) =>
        index === 0 && /^[A-Za-z]:$/.test(part)
          ? part
          : encodeURIComponent(part).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
      )
      .join('/') +
    '>)'
  );
}
