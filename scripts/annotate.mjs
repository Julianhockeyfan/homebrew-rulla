// node:test reporter that shows failures as GitHub annotations.
const esc = (text) => String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

export default async function* annotate(events) {
  for await (const { type, data } of events) {
    if (type !== 'test:fail') continue;
    const error = data.details?.error;
    const cause = error?.cause ?? error;
    yield `::error title=${esc(data.name).replace(/[:,]/g, ' ')}::${esc(cause?.stack ?? cause)}\n`;
  }
}
