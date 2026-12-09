// A GIF picked in a comment travels as its URL in the comment's text (the same
// pick every composer receives, see emojiPick). Rendered as text it was a bare
// link — so a comment's picture URLs are lifted out and drawn as pictures, the
// way the chat rooms already do, and the text keeps only the words around them.

const URL_RE = /https:\/\/[^\s]+/g
const IMAGE_RE = /\.(gif|png|jpe?g|webp|avif)(?:[?#][^\s]*)?$/i
const GIF_HOST_RE = /^https:\/\/(?:[\w-]+\.)?(?:klipy\.com|tenor\.com|giphy\.com)\//i

/** At most this many pictures are drawn from one comment's text. */
const MAX_GIFS = 4

export function isCommentGifUrl(url: string): boolean {
  return GIF_HOST_RE.test(url) || IMAGE_RE.test(url)
}

/** The comment's words, and the GIF / picture URLs it carried. */
export function splitCommentGifs(body: string): { text: string; gifs: string[] } {
  const gifs: string[] = []
  const text = body.replace(URL_RE, (url) => {
    if (gifs.length >= MAX_GIFS || !isCommentGifUrl(url)) return url
    gifs.push(url.replace(/#sticker$/, ''))
    return ''
  })
  return { text: text.replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ').trim(), gifs }
}
