/**
 * DSH Memory plugin (Client half).
 *
 * A sidebar panel entry (`memory`) and the Memory page it opens: library
 * status, the two actions, the four setting groups, and the change log.
 * Host data arrives over the plugin's own HTTP API; this module owns no
 * durable state.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-memory',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const NS = 'memory.page'
    const API = '/memory-plugin/api'
    const PANEL_ID = 'memory'
    /** Must match the Host's `PLUGIN_VERSION`; a mismatch means the Host was not reloaded. */
    const HOST_VERSION = '1.1.0'

    const ZH = {
      panel: '记忆',
      title: '记忆',
      subtitle: '本地 Markdown 记忆库。每个会话开始时注入一次清单，模型按需读取条目。',
      loading: '读取中…',
      loadFailed: '读取失败：{reason}',
      retry: '重试',
      hostStale: '宿主插件还是旧版本（{version}），新的整理逻辑和思考强度不会生效。重启 DSH 后刷新本页。',
      enabledOff: '记忆已关闭：不注入、不整理。在下方「整理」里打开「启用记忆」。',
      statEntries: '条目',
      statCategories: '类目',
      statChars: '注入预算',
      lastNone: '上次整理：从未',
      lastAt: '上次整理：{time}',
      actionConsolidate: '记忆整理',
      actionEstimating: '估算中…',
      actionOpen: '记忆管理',
      actionCancel: '取消整理',
      actionRunning: '整理中…',
      actionLog: '查看日志',
      actionHideLog: '收起日志',
      running: '整理中 {done}/{total}{current}',
      runningMaintenance: '会话已整理完，正在做全库维护…',
      confirmTitle: '本次整理需要确认',
      confirmBody: '待整理 {sessions} 个会话，预计 {chars} 字符，超过单次总字符上限 {limit}。本次先处理 {planned} 个会话。',
      confirmGo: '继续',
      confirmCancel: '先不跑',
      resultTitle: '上次结果',
      resultLine: '成功 {succeeded}，跳过 {skipped}，失败 {failed}',
      resultCancelled: '已取消，完成 {done}/{total}。',
      resultBudget: '达到单次上限，完成 {done}/{total}。下次点整理会继续。',
      resultRemaining: '还有 {count} 个会话留到下次。',
      resultFatal: '终止：{reason}',
      resultUsage: '模型 {calls} 次，输入 {input} / 输出 {output} tokens。',
      resultFailures: '失败明细',
      resultChanges: '变更清单',
      resultInterrupted: '上次整理意外中断。',
      retryFailed: '再整理一次（上次失败 {count} 个）',
      nothingPending: '没有待整理的会话。',
      reasonDisabled: '记忆已关闭：先在下方设置里打开「启用记忆」。',
      reasonNoModel: '找不到可用的整理模型：在「整理用的模型」里填 provider/model。',
      reasonRunning: '上一次整理还没结束，等它完成或点「取消整理」。',
      reasonNoSessionQuery: '这个环境没有提供会话查询服务，读不到历史会话。',
      consolidateFailed: '整理未能启动：{reason}',
      opened: '已打开记忆库目录。',
      openedFail: '打不开文件管理器，路径已显示，可手动复制：{path}',
      copied: '路径已复制到剪贴板。',
      save: '保存设置',
      saving: '保存中…',
      saved: '已保存。',
      effortNotSaved: '思考强度没有保存：宿主插件还是旧版本。值先留在输入框里，重启 DSH 后重新保存。',
      saveFailed: '保存失败：{reason}',
      settingsTitle: '设置',
      groupConsolidate: '整理',
      groupInject: '注入',
      groupStorage: '存储',
      groupSafety: '安全',
      logTitle: '变更日志（最近 40 条）',
      logEmpty: '（暂无记录）',
      hintBatch: '每次最多会话数',
      hintTurns: '每会话轮数（0 = 全部）',
      hintDays: '只处理最近天数（0 = 不限）',
      hintPerSessionChars: '每会话字符上限',
      hintTotalChars: '单次总字符上限',
      hintSteps: '单次操作上限',
      hintModel: '整理用的模型',
      hintReasoning: '思考强度',
      currentModel: '整理模型',
      currentEffort: '思考强度',
      effortModelDefault: '模型默认',
      effortUnsaved: '（未保存）',
      modelUnresolved: '未解析',
      reasoningFollowDefault: '跟随模型默认',
      reasoningFollowModel: '跟随模型默认（{effort}）',
      reasoningLoading: '读取可用档位…',
      reasoningUnsupported: '所选模型不支持思考强度，按模型默认。',
      reasoningUnknown: '所选模型不在目录中，可手填 low / high / max；不支持时会回退到模型默认。',
      reasoningUnavailable: '读不到模型目录，可手填 low / high / max；不支持时会回退到模型默认。',
      reasoningManualHint: '目录未提供该模型的档位，可手填 low / high / max；不支持时会回退到模型默认。',
      reasoningManualPlaceholder: 'low / high / max',
      modelFollowDefault: '跟随默认模型（{model}）',
      modelFollowDefaultPlain: '跟随默认模型',
      modelLoading: '读取供应商…',
      modelCurrent: '当前：{value}',
      providersUnavailable: '{count} 个供应商当前不可用',
      catalogUnavailable: '读不到供应商目录，请手填 provider/model。',
      modelRefresh: '刷新供应商目录',
      hintAllowDelete: '允许删除条目',
      hintAllowNewCategory: '允许新建类目',
      hintMaintenance: '整理时做全库维护',
      hintEnabled: '启用记忆',
      hintInjectChars: '注入总字符上限',
      hintInjectList: '清单字符上限',
      hintInjectFile: '单文件上限（profile / preferences）',
      hintFreshness: '注入整理状态行',
      hintEntryLimit: '单条目大小上限（字节）',
      hintMemoryDir: '记忆库路径',
      hintLogRetain: '变更日志保留条数',
      hintSensitive: '敏感信息拦截',
      hintReport: '拦截后告知用户',
      moreFailures: '（只显示前 8 条，共 {count} 条）',
      moreChanges: '（只显示前 40 条，共 {count} 条）',
      requestFailed: '请求失败：{reason}',
    }

    const EN = {
      panel: 'Memory',
      title: 'Memory',
      subtitle: 'A local Markdown memory library. One catalog is injected at the start of each session; the model reads entries on demand.',
      loading: 'Loading…',
      loadFailed: 'Could not load: {reason}',
      retry: 'Retry',
      hostStale: 'The Host plugin is still an older version ({version}); the new consolidation and reasoning-effort settings are not active. Restart DSH, then refresh this page.',
      enabledOff: 'Memory is off: nothing is injected or consolidated. Turn on “Memory enabled” under Consolidate below.',
      statEntries: 'entries',
      statCategories: 'categories',
      statChars: 'injection budget',
      lastNone: 'Last consolidation: never',
      lastAt: 'Last consolidation: {time}',
      actionConsolidate: 'Consolidate memory',
      actionEstimating: 'Estimating…',
      actionOpen: 'Open folder',
      actionCancel: 'Cancel',
      actionRunning: 'Consolidating…',
      actionLog: 'View log',
      actionHideLog: 'Hide log',
      running: 'Consolidating {done}/{total}{current}',
      runningMaintenance: 'Sessions are done; running whole-library maintenance…',
      confirmTitle: 'Confirm this run',
      confirmBody: '{sessions} sessions pending, about {chars} characters, above the per-run limit of {limit}. This run starts with {planned} sessions.',
      confirmGo: 'Continue',
      confirmCancel: 'Not now',
      resultTitle: 'Last result',
      resultLine: '{succeeded} succeeded, {skipped} skipped, {failed} failed',
      resultCancelled: 'Cancelled after {done}/{total}.',
      resultBudget: 'Reached the per-run limit after {done}/{total}. The next run continues.',
      resultRemaining: '{count} sessions stay for the next run.',
      resultFatal: 'Stopped: {reason}',
      resultUsage: '{calls} model calls, {input} input / {output} output tokens.',
      resultFailures: 'Failures',
      resultChanges: 'Changes',
      resultInterrupted: 'The previous run was interrupted.',
      retryFailed: 'Consolidate again ({count} failed last time)',
      nothingPending: 'Nothing to consolidate.',
      reasonDisabled: 'Memory is off: turn on “Memory enabled” in the settings below.',
      reasonNoModel: 'No model available: fill provider/model under “Consolidation model”.',
      reasonRunning: 'The previous run is still going. Wait for it or press Cancel.',
      reasonNoSessionQuery: 'This environment provides no session query service, so past sessions cannot be read.',
      consolidateFailed: 'Could not start: {reason}',
      opened: 'Opened the memory folder.',
      openedFail: 'Could not open a file manager. Copy this path: {path}',
      copied: 'Path copied to the clipboard.',
      save: 'Save settings',
      saving: 'Saving…',
      saved: 'Saved.',
      effortNotSaved: 'The reasoning effort was not saved: the Host plugin is still an older version. The value stays in the field; restart DSH, then save again.',
      saveFailed: 'Could not save: {reason}',
      settingsTitle: 'Settings',
      groupConsolidate: 'Consolidate',
      groupInject: 'Injection',
      groupStorage: 'Storage',
      groupSafety: 'Safety',
      logTitle: 'Change log (newest 40)',
      logEmpty: '(empty)',
      hintBatch: 'Sessions per run',
      hintTurns: 'Turns per session (0 = all)',
      hintDays: 'Only sessions from the last days (0 = any)',
      hintPerSessionChars: 'Characters per session',
      hintTotalChars: 'Characters per run',
      hintSteps: 'Operations per session',
      hintModel: 'Consolidation model',
      hintReasoning: 'Reasoning effort',
      currentModel: 'Consolidation model',
      currentEffort: 'Reasoning effort',
      effortModelDefault: 'model default',
      effortUnsaved: '(not saved)',
      modelUnresolved: 'unresolved',
      reasoningFollowDefault: 'Follow the model default',
      reasoningFollowModel: 'Follow the model default ({effort})',
      reasoningLoading: 'Reading available levels…',
      reasoningUnsupported: 'This model accepts no reasoning effort; the model default is used.',
      reasoningUnknown: 'This model is not in the catalog. Type low / high / max; an unsupported value falls back to the model default.',
      reasoningUnavailable: 'The model catalog is unavailable. Type low / high / max; an unsupported value falls back to the model default.',
      reasoningManualHint: 'This catalog entry has no effort metadata. Type low / high / max; an unsupported value falls back to the model default.',
      reasoningManualPlaceholder: 'low / high / max',
      modelFollowDefault: 'Follow the default ({model})',
      modelFollowDefaultPlain: 'Follow the default',
      modelLoading: 'Reading providers…',
      modelCurrent: 'Current: {value}',
      providersUnavailable: '{count} providers unavailable now',
      catalogUnavailable: 'No provider catalog available; type provider/model instead.',
      modelRefresh: 'Refresh providers',
      hintAllowDelete: 'Allow deleting entries',
      hintAllowNewCategory: 'Allow new categories',
      hintMaintenance: 'Whole-library maintenance',
      hintEnabled: 'Memory enabled',
      hintInjectChars: 'Injected characters',
      hintInjectList: 'Catalog characters',
      hintInjectFile: 'Per-file budget (profile / preferences)',
      hintFreshness: 'Inject the consolidation status line',
      hintEntryLimit: 'Entry size limit (bytes)',
      hintMemoryDir: 'Library path',
      hintLogRetain: 'Change-log entries kept',
      hintSensitive: 'Block sensitive values',
      hintReport: 'Tell the user what was blocked',
      moreFailures: '(showing the first 8 of {count})',
      moreChanges: '(showing the first 40 of {count})',
      requestFailed: 'Request failed: {reason}',
    }

    const DICT = { zh: ZH, en: EN }

    const REASONS = {
      disabled: 'reasonDisabled',
      'no-model': 'reasonNoModel',
      'already-running': 'reasonRunning',
      'nothing-pending': 'nothingPending',
      'no-session-query': 'reasonNoSessionQuery',
    }

    function interpolate(template, params) {
      return template.replace(/\{(\w+)\}/g, (match, name) => (name in (params ?? {}) ? String(params[name]) : match))
    }

    function formatTime(timestamp) {
      if (typeof timestamp !== 'number' || timestamp <= 0) return '—'
      const date = new Date(timestamp)
      const pad = (value) => String(value).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function formatChars(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return '0'
      if (number >= 1000) return `${(number / 1000).toFixed(number >= 10000 ? 0 : 1)}k`
      return String(number)
    }

    const CSS = `
.dsm-page { height: 100%; overflow: auto; background: var(--dsw-alias-bg-base); }
.dsm-inner { max-width: 820px; margin: 0 auto; padding: 28px 24px 64px; display: flex; flex-direction: column; gap: 16px;
  font-size: 13px; line-height: 1.55; color: var(--dsw-alias-label-primary); }
.dsm-head { display: flex; flex-direction: column; gap: 4px; }
.dsm-title { margin: 0; font-size: 20px; font-weight: 600; }
.dsm-sub { color: var(--dsw-alias-label-secondary); }
.dsm-card { background: var(--dsw-alias-bg-layer-1); border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 10px;
  padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
.dsm-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dsm-stats { display: flex; gap: 18px; flex-wrap: wrap; }
.dsm-stat { display: flex; flex-direction: column; gap: 2px; }
.dsm-stat b { font-size: 16px; font-weight: 600; }
.dsm-stat span { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsm-muted { color: var(--dsw-alias-label-secondary); }
.dsm-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; word-break: break-all; }
.dsm-btn { appearance: none; font: inherit; cursor: pointer; border-radius: 8px; padding: 6px 14px; min-height: 30px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.dsm-btn:hover { border-color: var(--dsw-alias-border-l2); }
.dsm-btn:disabled { opacity: 0.5; cursor: default; }
.dsm-btn-primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-bg-base); }
.dsm-btn-danger { color: var(--dsw-alias-state-error-primary); }
.dsm-warn { border-color: var(--dsw-alias-state-warn-primary); }
.dsm-note { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsm-error { color: var(--dsw-alias-state-error-primary); }
.dsm-success { color: var(--dsw-alias-state-success-primary); }
.dsm-list { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 2px; }
.dsm-group { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 10px; display: flex; flex-direction: column; gap: 8px; }
.dsm-group:first-of-type { border-top: none; padding-top: 0; }
.dsm-group h3 { margin: 0; font-size: 13px; font-weight: 600; }
.dsm-field { display: grid; grid-template-columns: minmax(160px, 1fr) minmax(0, 240px); gap: 8px 16px; align-items: center;
  color: var(--dsw-alias-label-secondary); }
.dsm-field-check { grid-template-columns: 1fr; }
.dsm-input { font: inherit; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base);
  border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 6px; padding: 0 10px; height: 34px; width: 100%;
  box-sizing: border-box; }
.dsm-input:focus-visible { outline: none; border-color: var(--dsw-alias-brand-primary); }
.dsm-check { display: inline-flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-primary); cursor: pointer; }
.dsm-progress { height: 4px; border-radius: 2px; background: var(--dsw-alias-bg-layer-2); overflow: hidden; }
.dsm-progress > div { height: 100%; background: var(--dsw-alias-brand-primary); transition: width 240ms ease; }
.dsm-log { max-height: 240px; overflow: auto; background: var(--dsw-alias-bg-layer-2); border-radius: 8px; padding: 10px 12px; }
.dsm-badge { display: inline-flex; align-items: center; justify-content: center; min-width: 16px; height: 16px; padding: 0 5px;
  border-radius: 8px; background: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-bg-base);
  font-size: 10px; line-height: 1; }
.dsm-chip { display: inline-flex; align-items: center; gap: 6px; padding: 2px 10px; border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; }
.dsm-chip-slug { color: var(--dsw-alias-label-secondary); font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
@media (max-width: 480px) {
  .dsm-field { grid-template-columns: 1fr; gap: 4px; }
}
`

    async function request(action, options) {
      const response = await fetch(`${API}/${action}`, {
        method: options?.method ?? 'GET',
        headers: options?.body === undefined ? undefined : { 'content-type': 'application/json' },
        body: options?.body === undefined ? undefined : JSON.stringify(options.body),
        credentials: 'same-origin',
      })
      const text = await response.text()
      let payload
      try { payload = text.length > 0 ? JSON.parse(text) : {} } catch { payload = { error: text.slice(0, 200) } }
      if (!response.ok) throw new Error(payload?.detail ?? payload?.error ?? `HTTP ${response.status}`)
      return payload
    }

    function MemoryIcon(props) {
      const size = props?.size ?? 16
      const color = props?.active === true ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)'
      const [failed, setFailed] = useState(0)
      useEffect(() => {
        let cancelled = false
        const read = () => {
          request('status').then((payload) => {
            if (cancelled) return
            const list = payload?.lastResult?.failures
            setFailed(Array.isArray(list) ? list.length : 0)
          }).catch(() => undefined)
        }
        read()
        const timer = setInterval(read, 20000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [])
      return h('span', { style: { position: 'relative', display: 'inline-flex', width: size, height: size } },
        h('svg', {
          width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true,
        },
        h('path', {
          d: 'M3 2.5h6.2L13 6.3V13a.5.5 0 0 1-.5.5h-9A.5.5 0 0 1 3 13V2.5Z',
          stroke: color, strokeWidth: 1.2, strokeLinejoin: 'round',
        }),
        h('path', { d: 'M9 2.6V6.4h3.8', stroke: color, strokeWidth: 1.2, strokeLinejoin: 'round' }),
        h('path', { d: 'M5.2 8.6h5.6M5.2 10.8h3.6', stroke: color, strokeWidth: 1.2, strokeLinecap: 'round' })),
        failed > 0
          ? h('span', {
            className: 'dsm-badge',
            style: { position: 'absolute', top: -6, right: -8 },
          }, failed > 99 ? '99' : String(failed))
          : null)
    }

    // One row of the settings grid. The control lives inside the same <label>,
    // so clicking the text focuses or toggles it without needing ids.
    function TextRow(props) {
      return h('label', { className: 'dsm-field' },
        h('span', null, props.label),
        h('input', {
          className: 'dsm-input',
          type: 'text',
          value: String(props.value ?? ''),
          onChange: event => props.onChange(event.target.value),
        }))
    }

    // A number row keeps the raw keystrokes, so the field can be cleared and
    // retyped instead of being rewritten to 0 on the first deletion.
    function NumberRow(props) {
      const [raw, setRaw] = useState(String(props.value ?? ''))
      useEffect(() => { setRaw(String(props.value ?? '')) }, [props.value])
      return h('label', { className: 'dsm-field' },
        h('span', null, props.label),
        h('input', {
          className: 'dsm-input',
          type: 'number',
          min: props.min,
          max: props.max,
          value: raw,
          onChange: (event) => {
            setRaw(event.target.value)
            const parsed = Number(event.target.value)
            props.onChange(Number.isFinite(parsed) ? parsed : 0)
          },
          onBlur: () => { setRaw(String(props.value ?? '')) },
        }))
    }

    function CheckRow(props) {
      return h('div', { className: 'dsm-field dsm-field-check' },
        h('label', { className: 'dsm-check' },
          h('input', {
            type: 'checkbox',
            checked: props.value === true,
            onChange: event => props.onChange(event.target.checked),
          }),
          h('span', null, props.label)))
    }

    // The model row offers the deployment's own routable catalog, grouped by
    // provider, instead of asking for a provider/model string. An empty value
    // means "follow the default selection"; a value the catalog no longer lists
    // stays selectable so saving never silently drops it.
    function ModelRow(props) {
      if (props.unavailable) {
        return h('label', { className: 'dsm-field' },
          h('span', null, props.label),
          h('input', {
            className: 'dsm-input',
            type: 'text',
            value: String(props.value ?? ''),
            placeholder: 'provider/model',
            onChange: event => props.onChange(event.target.value),
          }))
      }
      const follow = props.defaultLabel.length > 0
        ? interpolate(props.t('modelFollowDefault'), { model: props.defaultLabel })
        : props.t('modelFollowDefaultPlain')
      return h('label', { className: 'dsm-field' },
        h('span', null, props.label),
        h('select', {
          className: 'dsm-input',
          value: String(props.value ?? ''),
          disabled: props.loading,
          onChange: event => props.onChange(event.target.value),
        },
        h('option', { value: '' }, props.loading ? props.t('modelLoading') : follow),
        props.extra !== null
          ? h('option', { value: props.extra }, interpolate(props.t('modelCurrent'), { value: props.extra }))
          : null,
        props.groups.map(group => h('optgroup', { key: group.id, label: group.name },
          group.models.map(model => h('option', { key: model.value, value: model.value }, model.label))))))
    }

    // The effort choices are adapter-owned. When the catalog carries the
    // metadata, show exactly those levels. A catalog from an older Host (or an
    // uncatalogued model) has no metadata at all: do not claim the model
    // "does not support" effort, let the user type one instead.
    function EffortRow(props) {
      const t = props.t
      const efforts = Array.isArray(props.efforts) ? props.efforts : []
      const current = String(props.value ?? '')
      const field = (control, note) => h('div', { className: 'dsm-field' },
        h('span', null, props.label),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          control,
          note === null ? null : h('span', { className: 'dsm-note' }, note)))
      const manual = (note) => field(h('input', {
        className: 'dsm-input',
        type: 'text',
        value: current,
        placeholder: t('reasoningManualPlaceholder'),
        onChange: event => props.onChange(event.target.value),
      }), note)

      if (props.loading === true) {
        return field(h('input', {
          className: 'dsm-input',
          type: 'text',
          value: current,
          placeholder: t('reasoningLoading'),
          disabled: true,
        }), null)
      }
      if (props.unavailable === true) return manual(t('reasoningUnavailable'))
      if (props.known === false) return manual(t('reasoningUnknown'))
      if (props.reasoningKnown === false) return manual(t('reasoningManualHint'))
      if (efforts.length === 0) {
        return field(h('input', {
          className: 'dsm-input',
          type: 'text',
          value: current,
          disabled: true,
        }), t('reasoningUnsupported'))
      }

      const defaultValue = typeof props.defaultEffort === 'string' ? props.defaultEffort : ''
      const defaultEffort = efforts.find(effort => effort.id === defaultValue)
      const follow = defaultEffort === undefined
        ? t('reasoningFollowDefault')
        : interpolate(t('reasoningFollowModel'), { effort: defaultEffort.name })
      const currentKnown = current.length > 0 && efforts.some(effort => effort.id === current)
      return field(h('select', {
        className: 'dsm-input',
        value: current,
        onChange: event => props.onChange(event.target.value),
      },
      h('option', { value: '' }, follow),
      current.length > 0 && !currentKnown
        ? h('option', { value: current }, interpolate(t('modelCurrent'), { value: current }))
        : null,
      efforts.map(effort => h('option', { key: effort.id, value: effort.id },
        String(effort.description ?? '').length > 0
          ? `${effort.name} — ${effort.description}`
          : effort.name))), null)
    }

    function MemoryPage(props) {
      const [status, setStatus] = useState(null)
      const [error, setError] = useState(null)
      const [draft, setDraft] = useState(null)
      const [notice, setNotice] = useState(null)
      const [confirm, setConfirm] = useState(null)
      const [showLog, setShowLog] = useState(false)
      const [busy, setBusy] = useState(false)
      const [catalog, setCatalog] = useState(null)
      const [catalogLoading, setCatalogLoading] = useState(true)
      const mounted = useRef(true)

      const t = useCallback((key, params) => {
        if (typeof props?.t === 'function') return props.t(key, params)
        return interpolate(ZH[key] ?? key, params)
      }, [props?.t])

      const load = useCallback(async () => {
        try {
          const payload = await request('status')
          if (!mounted.current) return
          setStatus(payload)
          setError(null)
          setDraft(current => current ?? normalizeSettings(payload.settings))
        } catch (cause) {
          if (!mounted.current) return
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }, [])

      const readCatalog = useCallback(async (refresh) => {
        setCatalogLoading(true)
        try {
          const payload = await request(refresh === true ? 'models?refresh=1' : 'models')
          if (mounted.current) setCatalog(payload)
        } catch {
          if (mounted.current) setCatalog({ available: false, groups: [], failures: [] })
        } finally {
          if (mounted.current) setCatalogLoading(false)
        }
      }, [])

      useEffect(() => {
        mounted.current = true
        load()
        void readCatalog(false)
        return () => { mounted.current = false }
      }, [load, readCatalog])

      const running = status?.run !== null && status?.run !== undefined
      useEffect(() => {
        if (!running) return undefined
        const timer = setInterval(() => { load() }, 1200)
        return () => clearInterval(timer)
      }, [running, load])

      const reportFailure = useCallback((cause) => {
        const message = cause instanceof Error ? cause.message : String(cause)
        setNotice({ kind: 'error', text: t('requestFailed', { reason: message }) })
      }, [t])

      const consolidate = async (confirmNow) => {
        setBusy(true)
        setNotice(null)
        try {
          const payload = await request('consolidate', { method: 'POST', body: { confirm: confirmNow === true } })
          if (!mounted.current) return
          if (payload?.started === true) {
            setConfirm(null)
            await load()
            return
          }
          if (payload?.reason === 'needs-confirm') {
            setConfirm(payload.estimate ?? { sessions: 0, chars: 0 })
            return
          }
          const reasonKey = REASONS[payload?.reason]
          setNotice({
            kind: payload?.reason === 'nothing-pending' ? 'muted' : 'error',
            text: reasonKey !== undefined
              ? t(reasonKey)
              : t('consolidateFailed', { reason: String(payload?.reason ?? 'error') }),
          })
        } catch (cause) {
          if (mounted.current) reportFailure(cause)
        } finally {
          if (mounted.current) setBusy(false)
        }
      }

      const cancel = async () => {
        setBusy(true)
        try {
          await request('cancel', { method: 'POST', body: {} })
          await load()
        } catch (cause) {
          if (mounted.current) reportFailure(cause)
        } finally {
          if (mounted.current) setBusy(false)
        }
      }

      const openFolder = async () => {
        setBusy(true)
        try {
          const payload = await request('open', { method: 'POST', body: {} })
          if (!mounted.current) return
          if (payload?.opened === true) {
            setNotice({ kind: 'success', text: t('opened') })
            return
          }
          try {
            await navigator.clipboard.writeText(payload?.path ?? '')
            setNotice({ kind: 'muted', text: `${t('openedFail', { path: payload?.path ?? '' })} ${t('copied')}` })
          } catch {
            setNotice({ kind: 'muted', text: t('openedFail', { path: payload?.path ?? '' }) })
          }
        } catch (cause) {
          if (mounted.current) reportFailure(cause)
        } finally {
          if (mounted.current) setBusy(false)
        }
      }

      const save = async () => {
        setBusy(true)
        setNotice(null)
        try {
          const payload = await request('settings', { method: 'POST', body: { settings: draft } })
          if (!mounted.current) return
          const echoed = payload?.settings !== null
            && typeof payload?.settings === 'object'
            && Object.prototype.hasOwnProperty.call(payload.settings, 'consolidateReasoningEffort')
          const next = normalizeSettings(payload?.settings)
          const typed = typeof draft?.consolidateReasoningEffort === 'string' ? draft.consolidateReasoningEffort : ''
          // An old Host drops the unknown key and echoes settings without it.
          // Keep what the user typed visible and say it was not saved, instead
          // of silently clearing the field.
          setDraft({
            ...next,
            consolidateReasoningEffort: echoed ? next.consolidateReasoningEffort : typed,
          })
          setNotice(echoed
            ? { kind: 'success', text: t('saved') }
            : { kind: 'error', text: t('effortNotSaved') })
          await load()
        } catch (cause) {
          if (!mounted.current) return
          setNotice({ kind: 'error', text: t('saveFailed', { reason: cause instanceof Error ? cause.message : String(cause) }) })
        } finally {
          if (mounted.current) setBusy(false)
        }
      }

      const set = (key) => (value) => setDraft(current => ({ ...(current ?? {}), [key]: value }))

      if (error !== null && status === null) {
        return h('div', { className: 'dsm-page' },
          h('style', null, CSS),
          h('div', { className: 'dsm-inner' },
            h('p', { className: 'dsm-error', role: 'alert' }, t('loadFailed', { reason: error })),
            h('button', { className: 'dsm-btn', type: 'button', onClick: load }, t('retry'))))
      }
      if (status === null || draft === null) {
        return h('div', { className: 'dsm-page' },
          h('style', null, CSS),
          h('div', { className: 'dsm-inner' }, h('p', { className: 'dsm-muted' }, t('loading'))))
      }

      const lastResult = status.lastResult
      const failures = Array.isArray(lastResult?.failures)
        ? lastResult.failures.filter(item => item !== null && typeof item === 'object')
        : []
      const changes = Array.isArray(lastResult?.changes) ? lastResult.changes : []
      const disabled = status.enabled === false
      const hostStale = typeof status.pluginVersion !== 'string' || status.pluginVersion !== HOST_VERSION
      const maintenancePhase = status.run?.phase === 'maintenance'

      const catalogGroups = (catalog?.groups ?? []).map(group => ({
        id: group.id,
        name: group.name ?? group.id,
        models: (group.models ?? []).map(model => ({
          value: `${group.id}/${model.id}`,
          label: model.name !== undefined && model.name !== model.id ? `${model.name}（${model.id}）` : model.id,
          efforts: Array.isArray(model.efforts) ? model.efforts : [],
          reasoningKnown: model.reasoningKnown === true,
          defaultEffort: typeof model.defaultEffort === 'string' ? model.defaultEffort : '',
        })),
      }))
      const modelUnavailable = catalog !== null && catalog.available === false
      const currentModel = draft.consolidateModel
      const modelInCatalog = catalogGroups.some(group => group.models.some(model => model.value === currentModel))
      const modelExtra = currentModel.length > 0 && !modelInCatalog ? currentModel : null
      const defaultLabel = typeof status.defaultModel === 'string' ? status.defaultModel : ''
      const inspectModel = currentModel.length > 0 ? currentModel : defaultLabel
      const selectedCatalogModel = catalogGroups
        .flatMap(group => group.models)
        .find(model => model.value === inspectModel) ?? null
      const effortOptions = selectedCatalogModel?.efforts ?? []
      const effortDefault = selectedCatalogModel?.defaultEffort ?? ''
      const statusModel = status.model ?? {}
      const statusModelLabel = typeof statusModel.provider === 'string' && statusModel.provider.length > 0
        && typeof statusModel.model === 'string' && statusModel.model.length > 0
        ? `${statusModel.provider}/${statusModel.model}`
        : t('modelUnresolved')
      const savedEffort = typeof statusModel.reasoningEffort === 'string' ? statusModel.reasoningEffort : ''
      const draftEffort = typeof draft.consolidateReasoningEffort === 'string' ? draft.consolidateReasoningEffort : ''
      const effortDisplay = (savedEffort.length > 0 ? savedEffort : draftEffort).length > 0
        ? (savedEffort.length > 0 ? savedEffort : draftEffort)
        : t('effortModelDefault')
      const effortUnsaved = savedEffort.length === 0 && draftEffort.length > 0 ? t('effortUnsaved') : ''

      const statusCard = h('div', { className: 'dsm-card' },
        h('div', { className: 'dsm-stats' },
          h('div', { className: 'dsm-stat' }, h('b', null, String(status.entryCount ?? 0)), h('span', null, t('statEntries'))),
          h('div', { className: 'dsm-stat' }, h('b', null, String((status.categories ?? []).length)), h('span', null, t('statCategories'))),
          h('div', { className: 'dsm-stat' }, h('b', null, formatChars(status.settings?.injectChars ?? 0)), h('span', null, t('statChars')))),
        h('div', { className: 'dsm-mono dsm-muted' }, status.memoryDir),
        h('div', { className: 'dsm-mono dsm-muted' },
          `${t('currentModel')}：${statusModelLabel} · ${t('currentEffort')}：${effortDisplay}${effortUnsaved}`),
        (status.categories ?? []).length > 0
          ? h('div', { className: 'dsm-row' },
            (status.categories ?? []).map(category => h('span', { key: category.name, className: 'dsm-chip' },
              `${category.label} ${category.entries}`,
              category.label === category.name ? null : h('span', { className: 'dsm-chip-slug' }, category.name))))
          : null,
        h('div', { className: 'dsm-muted' },
          status.lastConsolidatedAt === null || status.lastConsolidatedAt === undefined
            ? t('lastNone')
            : t('lastAt', { time: formatTime(status.lastConsolidatedAt) })),
        running
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            h('div', null, maintenancePhase
              ? t('runningMaintenance')
              : t('running', {
                done: status.run.done ?? 0,
                total: status.run.total ?? 0,
                current: status.run.current ? ` · ${status.run.current}` : '',
              })),
            h('div', { className: 'dsm-progress' },
              h('div', {
                style: {
                  width: maintenancePhase
                    ? '100%'
                    : `${status.run.total > 0 ? Math.round((status.run.done / status.run.total) * 100) : 8}%`,
                },
              })))
          : null,
        lastResult === null || lastResult === undefined
          ? null
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            h('div', null, `${t('resultTitle')}：${t('resultLine', {
              succeeded: lastResult.succeeded ?? 0,
              skipped: lastResult.skipped ?? 0,
              failed: failures.length,
            })}`),
            lastResult.outcome === 'interrupted' ? h('div', { className: 'dsm-warn dsm-note' }, t('resultInterrupted')) : null,
            lastResult.outcome === 'cancelled'
              ? h('div', { className: 'dsm-note' }, t('resultCancelled', { done: lastResult.done ?? 0, total: lastResult.total ?? 0 }))
              : null,
            lastResult.outcome === 'budget'
              ? h('div', { className: 'dsm-note' }, t('resultBudget', { done: lastResult.done ?? 0, total: lastResult.total ?? 0 }))
              : null,
            lastResult.outcome === 'partial' && (lastResult.remaining ?? 0) > 0
              ? h('div', { className: 'dsm-note' }, t('resultRemaining', { count: lastResult.remaining }))
              : null,
            lastResult.tokens !== undefined && (lastResult.tokens.inputTokens + lastResult.tokens.outputTokens) > 0
              ? h('div', { className: 'dsm-note' }, t('resultUsage', {
                calls: lastResult.tokens.calls,
                input: lastResult.tokens.inputTokens,
                output: lastResult.tokens.outputTokens,
              }))
              : null,
            lastResult.fatal ? h('div', { className: 'dsm-error' }, t('resultFatal', { reason: lastResult.fatal })) : null,
            failures.length > 0
              ? h('div', null,
                h('div', { className: 'dsm-note' },
                  t('resultFailures'),
                  failures.length > 8 ? ` ${t('moreFailures', { count: failures.length })}` : ''),
                h('ul', { className: 'dsm-list' },
                  failures.slice(0, 8).map((failure, index) => h('li', { key: `${failure.id ?? index}` },
                    `${failure.title ?? failure.id}：${failure.reason}`))),
                h('button', {
                  className: 'dsm-btn',
                  type: 'button',
                  disabled: busy || running || disabled,
                  onClick: () => { void consolidate(false) },
                }, t('retryFailed', { count: failures.length })))
              : null,
            changes.length > 0
              ? h('details', null,
                h('summary', { className: 'dsm-note' },
                  `${t('resultChanges')}（${changes.length}）`,
                  changes.length > 40 ? ` ${t('moreChanges', { count: changes.length })}` : ''),
                h('ul', { className: 'dsm-list' }, changes.slice(0, 40).map((line, index) => h('li', { key: String(index) }, line))))
              : null))

      const actions = h('div', { className: 'dsm-row' },
        h('button', {
          className: 'dsm-btn dsm-btn-primary',
          type: 'button',
          disabled: busy || running || disabled,
          onClick: () => { void consolidate(false) },
        }, busy ? t('actionEstimating') : running ? t('actionRunning') : t('actionConsolidate')),
        running
          ? h('button', { className: 'dsm-btn dsm-btn-danger', type: 'button', disabled: busy, onClick: () => { void cancel() } }, t('actionCancel'))
          : null,
        h('button', { className: 'dsm-btn', type: 'button', disabled: busy, onClick: () => { void openFolder() } }, t('actionOpen')),
        h('button', {
          className: 'dsm-btn',
          type: 'button',
          onClick: () => { setShowLog(value => !value) },
        }, showLog ? t('actionHideLog') : t('actionLog')))

      const confirmBox = confirm === null ? null : h('div', { className: 'dsm-card dsm-warn' },
        h('strong', null, t('confirmTitle')),
        h('div', null, t('confirmBody', {
          sessions: confirm.sessions ?? 0,
          chars: formatChars(confirm.chars ?? 0),
          limit: formatChars(status.settings?.totalChars ?? 0),
          planned: confirm.planned ?? 0,
        })),
        h('div', { className: 'dsm-row' },
          h('button', { className: 'dsm-btn dsm-btn-primary', type: 'button', disabled: busy, onClick: () => { void consolidate(true) } }, t('confirmGo')),
          h('button', { className: 'dsm-btn', type: 'button', onClick: () => setConfirm(null) }, t('confirmCancel'))))

      const noticeLine = notice === null ? null : h('div', {
        className: notice.kind === 'error' ? 'dsm-error' : notice.kind === 'success' ? 'dsm-success' : 'dsm-note',
        role: notice.kind === 'error' ? 'alert' : 'status',
      }, notice.text)

      const staleError = error !== null && status !== null
        ? h('div', { className: 'dsm-error dsm-note', role: 'status' }, t('loadFailed', { reason: error }))
        : null

      const settings = h('div', { className: 'dsm-card' },
        h('strong', null, t('settingsTitle')),
        h('div', { className: 'dsm-group' },
          h('h3', null, t('groupConsolidate')),
          h(CheckRow, { label: t('hintEnabled'), value: draft.enabled, onChange: set('enabled') }),
          h(ModelRow, {
            label: t('hintModel'),
            value: currentModel,
            onChange: (value) => setDraft(current => ({
              ...(current ?? {}),
              consolidateModel: value,
              // An effort belongs to one model; keep the pair valid when the
              // model changes instead of sending a level the new model rejects.
              consolidateReasoningEffort: '',
            })),
            groups: catalogGroups,
            extra: modelExtra,
            defaultLabel,
            loading: catalogLoading,
            unavailable: modelUnavailable,
            t,
          }),
          h(EffortRow, {
            label: t('hintReasoning'),
            value: draft.consolidateReasoningEffort,
            onChange: set('consolidateReasoningEffort'),
            efforts: effortOptions,
            defaultEffort: effortDefault,
            known: selectedCatalogModel !== null,
            reasoningKnown: selectedCatalogModel?.reasoningKnown === true,
            loading: catalogLoading,
            unavailable: modelUnavailable,
            t,
          }),
          h('div', { className: 'dsm-field dsm-field-check' },
            h('div', { className: 'dsm-row' },
              h('button', {
                className: 'dsm-btn',
                type: 'button',
                disabled: catalogLoading,
                onClick: () => { void readCatalog(true) },
              }, t('modelRefresh')),
              modelUnavailable ? h('span', { className: 'dsm-note' }, t('catalogUnavailable')) : null)),
          (catalog?.failures ?? []).length > 0
            ? h('details', null,
              h('summary', { className: 'dsm-note' }, t('providersUnavailable', { count: catalog.failures.length })),
              h('ul', { className: 'dsm-list' },
                catalog.failures.slice(0, 10).map(failure => h('li', { key: failure.id }, `${failure.name}：${failure.message}`))))
            : null,
          h(NumberRow, { label: t('hintBatch'), value: draft.batchSessions, min: 1, max: 50, onChange: set('batchSessions') }),
          h(NumberRow, { label: t('hintTurns'), value: draft.perSessionTurns, min: 0, max: 500, onChange: set('perSessionTurns') }),
          h(NumberRow, { label: t('hintDays'), value: draft.onlyRecentDays, min: 0, max: 3650, onChange: set('onlyRecentDays') }),
          h(NumberRow, { label: t('hintPerSessionChars'), value: draft.perSessionChars, min: 2000, max: 400000, onChange: set('perSessionChars') }),
          h(NumberRow, { label: t('hintTotalChars'), value: draft.totalChars, min: 10000, max: 5000000, onChange: set('totalChars') }),
          h(NumberRow, { label: t('hintSteps'), value: draft.maxToolSteps, min: 1, max: 200, onChange: set('maxToolSteps') }),
          h(CheckRow, { label: t('hintAllowDelete'), value: draft.allowDelete, onChange: set('allowDelete') }),
          h(CheckRow, { label: t('hintAllowNewCategory'), value: draft.allowNewCategory, onChange: set('allowNewCategory') }),
          h(CheckRow, { label: t('hintMaintenance'), value: draft.maintenance, onChange: set('maintenance') })),
        h('div', { className: 'dsm-group' },
          h('h3', null, t('groupInject')),
          h(NumberRow, { label: t('hintInjectChars'), value: draft.injectChars, min: 2000, max: 200000, onChange: set('injectChars') }),
          h(NumberRow, { label: t('hintInjectList'), value: draft.injectListChars, min: 200, max: 100000, onChange: set('injectListChars') }),
          h(NumberRow, { label: t('hintInjectFile'), value: draft.injectFileChars, min: 200, max: 50000, onChange: set('injectFileChars') }),
          h(CheckRow, { label: t('hintFreshness'), value: draft.injectFreshness, onChange: set('injectFreshness') }),
          h(NumberRow, { label: t('hintEntryLimit'), value: draft.singleEntryLimitBytes, min: 1024, max: 65536, onChange: set('singleEntryLimitBytes') })),
        h('div', { className: 'dsm-group' },
          h('h3', null, t('groupStorage')),
          h(TextRow, { label: t('hintMemoryDir'), value: draft.memoryDir, onChange: set('memoryDir') }),
          h(NumberRow, { label: t('hintLogRetain'), value: draft.logRetain, min: 20, max: 2000, onChange: set('logRetain') })),
        h('div', { className: 'dsm-group' },
          h('h3', null, t('groupSafety')),
          h(CheckRow, { label: t('hintSensitive'), value: draft.sensitiveGuard, onChange: set('sensitiveGuard') }),
          h(CheckRow, { label: t('hintReport'), value: draft.reportRejected, onChange: set('reportRejected') })),
        h('div', { className: 'dsm-row' },
          h('button', { className: 'dsm-btn dsm-btn-primary', type: 'button', disabled: busy, onClick: () => { void save() } },
            busy ? t('saving') : t('save'))))

      const logCard = showLog
        ? h('div', { className: 'dsm-card' },
          h('strong', null, t('logTitle')),
          h('div', { className: 'dsm-log dsm-mono' },
            (status.log ?? []).length === 0
              ? h('div', { className: 'dsm-muted' }, t('logEmpty'))
              : (status.log ?? []).map((line, index) => h('div', { key: String(index) }, line))))
        : null

      return h('div', { className: 'dsm-page' },
        h('style', null, CSS),
        h('div', { className: 'dsm-inner' },
          h('div', { className: 'dsm-head' },
            h('h1', { className: 'dsm-title' }, t('title')),
            h('div', { className: 'dsm-sub' }, t('subtitle'))),
          disabled ? h('div', { className: 'dsm-card dsm-warn dsm-note' }, t('enabledOff')) : null,
          hostStale
            ? h('div', { className: 'dsm-card dsm-warn dsm-note' },
              t('hostStale', { version: typeof status.pluginVersion === 'string' ? status.pluginVersion : '—' }))
            : null,
          staleError,
          statusCard,
          confirmBox,
          actions,
          noticeLine,
          settings,
          logCard))
    }

    function normalizeSettings(raw) {
      const source = raw === null || typeof raw !== 'object' ? {} : raw
      return {
        enabled: source.enabled !== false,
        consolidateModel: typeof source.consolidateModel === 'string' ? source.consolidateModel : '',
        consolidateReasoningEffort: typeof source.consolidateReasoningEffort === 'string' ? source.consolidateReasoningEffort : '',
        batchSessions: Number(source.batchSessions ?? 8),
        perSessionTurns: Number(source.perSessionTurns ?? 12),
        onlyRecentDays: Number(source.onlyRecentDays ?? 30),
        perSessionChars: Number(source.perSessionChars ?? 60000),
        totalChars: Number(source.totalChars ?? 500000),
        maxToolSteps: Number(source.maxToolSteps ?? 32),
        allowDelete: source.allowDelete === true,
        allowNewCategory: source.allowNewCategory !== false,
        maintenance: source.maintenance !== false,
        injectChars: Number(source.injectChars ?? 20000),
        injectListChars: Number(source.injectListChars ?? 6000),
        injectFileChars: Number(source.injectFileChars ?? 3000),
        injectFreshness: source.injectFreshness !== false,
        singleEntryLimitBytes: Number(source.singleEntryLimitBytes ?? 8192),
        memoryDir: typeof source.memoryDir === 'string' ? source.memoryDir : '',
        logRetain: Number(source.logRetain ?? 200),
        sensitiveGuard: source.sensitiveGuard !== false,
        reportRejected: source.reportRejected !== false,
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICT), 'memory: dictionaries')
        const translate = ctx.locale.bind(NS)
        const t = (key, params) => interpolate(translate(key) ?? key, params)
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({ t }),
        }, MemoryPage))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 30,
          locale: NS,
          label: () => t('panel'),
        }, MemoryIcon))
      },
    }
  },
})
