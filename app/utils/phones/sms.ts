// The command that puts an incoming SMS on the device.
//
// The Genymotion web player exposes the device's baseband over its data channel;
// its own Phone widget sends `sms send <number> <text>` as one raw line. Raw means
// raw: nothing is escaped, so a newline in the body would end the command early
// and a control character could do worse. The text is flattened to one line here,
// and an empty result means "nothing to inject".

/** The baseband line for an incoming SMS, or null when there is nothing to send. */
export function basebandSmsCommand(from: string, body: string): string | null {
  const number = String(from ?? '').replace(/[^0-9+]/g, '')
  if (!number) return null
  const text = String(body ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
  if (!text) return null
  return `sms send ${number} ${text}`
}
