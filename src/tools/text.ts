export const MAX_OUTPUT_CHARS = 30_000;

export const truncateMiddle = (text: string, max = MAX_OUTPUT_CHARS): string => {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  const omitted = text.length - max;
  return `${text.slice(0, head)}\n... [${omitted} characters omitted] ...\n${text.slice(text.length - tail)}`;
};
