import type { Plugin } from 'vite'

const catalogueLoader = /\/catalogues\/[^/]+\/(common|admin)\.ts\?url$/

/** Use hashed module URLs so a failed native import can be retried with a fresh URL. */
export function catalogueChunks(): Plugin {
  return {
    name: 'hourmere-catalogue-chunks',
    apply: 'build',
    applyToEnvironment: (environment) => environment.config.consumer === 'client',
    enforce: 'pre',
    load(id) {
      const group = id.match(catalogueLoader)?.[1]
      if (!group) return
      const reference = this.emitFile({
        type: 'chunk',
        id: id.slice(0, -'?url'.length),
        preserveSignature: 'strict',
      })
      // The source glob identifies all modules in the runtime graph. Each generated
      // loader closes over its own emitted asset, so only the retry query can vary.
      return `
        export default async function loadCatalogue(attempt) {
          const { ${group}: catalogue } = await import.meta.ROLLUP_FILE_URL_${reference}(attempt)
          if (!catalogue || typeof catalogue !== 'object') throw new Error('Invalid interface catalogue')
          return catalogue
        }
      `
    },
    resolveFileUrl({ moduleId, relativePath }) {
      if (!catalogueLoader.test(moduleId)) return
      // Emit the native import after Vite's import analysis. A catalogue failure belongs
      // to the locale fallback, while a Vite preload error can reload the whole page.
      return `((attempt) => {
        const target = new URL(${JSON.stringify(relativePath)}, import.meta.url)
        // A browser caches failed module imports using their original URL.
        if (attempt) target.searchParams.set('retry', String(attempt))
        return import(target.href)
      })`
    },
  }
}
