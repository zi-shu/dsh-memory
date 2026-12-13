/**
 * Model catalog lookup for the consolidation-model picker.
 *
 * DSH 0.2.3-alpha.3 moved the catalog off the Session controller: the settings
 * controller's `modelController.catalog()` is now the Host API behind the
 * composer's model picker (`remote.models.catalog()` over the Remote API).
 * `sessionController.modelCatalog()` existed before that release, so it stays
 * as a fallback for profiles running an older DSH.
 */

/** @typedef {{ available: boolean, error: string | null, default: { provider: string, model: string } | null, groups: Array<{ id: string, name: string, models: Array<{ id: string, name: string }> }>, failures: Array<{ id: string, name: string, message: string }>, at: number }} ModelCatalogView */

/**
 * Read the deployment catalog from whichever Host service this DSH exposes.
 * @param ctx - Host context; both candidate services are optional.
 * @returns the raw catalog, or `null` plus the reason it could not be read.
 */
export async function readModelCatalog(ctx) {
  const modelController = ctx.get('modelController')
  if (modelController !== undefined && typeof modelController.catalog === 'function') {
    try {
      return { catalog: await modelController.catalog(), error: null }
    } catch (cause) {
      return { catalog: null, error: cause instanceof Error ? cause.message : String(cause) }
    }
  }
  const sessionController = ctx.get('sessionController')
  if (sessionController !== undefined && typeof sessionController.modelCatalog === 'function') {
    try {
      return { catalog: await sessionController.modelCatalog(), error: null }
    } catch (cause) {
      return { catalog: null, error: cause instanceof Error ? cause.message : String(cause) }
    }
  }
  // Neither service is mounted: name both probes so the log line says what was
  // looked for instead of only reporting that something was missing.
  return { catalog: null, error: 'model-catalog-unavailable (modelController.catalog / sessionController.modelCatalog)' }
}

/**
 * Project the Host catalog into the shape the Memory page consumes. Only the
 * fields the page renders survive, so a Host-side catalog change that adds
 * metadata cannot leak into the wire payload.
 * @param catalog - Raw catalog, or `null` when the read failed.
 * @param error - Failure reason, or `null` on success.
 * @param at - Cache timestamp carried to the page.
 * @returns the JSON-ready view.
 */
export function projectModelCatalog(catalog, error, at) {
  const groups = catalog?.groups
  const failures = catalog?.failures
  return {
    available: catalog !== null && catalog !== undefined,
    error,
    default: catalog?.default === undefined || catalog?.default === null
      ? null
      : { provider: catalog.default.provider, model: catalog.default.model },
    groups: (Array.isArray(groups) ? groups : []).map(group => ({
      id: group.id,
      name: group.name ?? group.id,
      models: (Array.isArray(group.models) ? group.models : []).map(model => ({
        id: model.id,
        name: model.name ?? model.id,
        // Current DSH catalogs expose the adapter-owned selectable efforts on
        // each model. Older hosts omit `reasoning`; the page then falls back to
        // "follow the model default" instead of inventing levels.
        efforts: Array.isArray(model.reasoning?.efforts)
          ? model.reasoning.efforts.map(effort => ({
            id: effort.id,
            name: effort.name ?? effort.id,
            description: effort.description ?? '',
          }))
          : [],
        // Distinguish "the adapter says there is no reasoning" from "this
        // catalog payload has no reasoning metadata at all" (an older Host).
        reasoningKnown: model.reasoning !== undefined,
        defaultEffort: typeof model.reasoning?.defaultEffort === 'string'
          ? model.reasoning.defaultEffort
          : '',
      })),
    })),
    failures: (Array.isArray(failures) ? failures : []).map(failure => ({
      id: failure.id,
      name: failure.name ?? failure.id,
      message: failure.message ?? '',
    })),
    at,
  }
}
