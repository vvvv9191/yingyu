// Vercel's Node.js function entrypoint. The same request handler is used by
// the local Node server so the API behavior stays identical in both modes.
import handler from '../server/index.js'

export default handler
