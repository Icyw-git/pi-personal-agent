/** Shared presentation for the phone's task list, mail detail and ledger. */
export const MOBILE_WORKSPACE_STYLE = `
.mobile-workspace {
  --page: #f6f3f0;
  --page-glow: #fcfaf7;
  --surface: #fffefc;
  --surface-strong: #ffffff;
  --ink: #241f22;
  --muted: #686064;
  --line: #dfd7d9;
  --line-strong: #c9bfc3;
  --accent: #6d3455;
  --accent-ink: #411f35;
  --tint: #f2e6ec;
  --accent-wash: #f8eef3;
  --success: #eaf2ec;
  --success-line: #b7cab9;
  --success-ink: #315b3a;
  --warning: #fff0e4;
  --warning-line: #e2bea4;
  --warning-ink: #74371d;
  --radius: 14px;
  --radius-small: 9px;
  --feedback: 170ms cubic-bezier(.2,.7,.2,1);
  color-scheme: light;
  margin: 0;
  padding: 0;
  background:
    radial-gradient(circle at 8% -8%, var(--page-glow) 0, transparent 38rem),
    var(--page);
  color: var(--ink);
  font-family: "HarmonyOS Sans SC",system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
  font-size: 1rem;
  line-height: 1.7;
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
}
.mobile-workspace [hidden] { display: none !important; }
.mobile-workspace main {
  box-sizing: border-box;
  max-width: 700px;
  margin: 0 auto;
  padding: 22px max(18px, env(safe-area-inset-right)) max(36px, env(safe-area-inset-bottom)) max(18px, env(safe-area-inset-left));
}
.mobile-workspace h1 { margin: 4px 0 9px; font-size: clamp(1.65rem, 6vw, 2.1rem); line-height: 1.2; font-weight: 760; letter-spacing: -.025em; overflow-wrap: anywhere; }
.mobile-workspace h2 { margin: 0 0 8px; padding: 0; border: 0; font-size: 1.125rem; line-height: 1.35; }
.mobile-workspace p { margin: 0 0 8px; }
.mobile-workspace .meta { color: var(--muted); font-size: .875rem; }
.mobile-workspace a { color: var(--accent); text-underline-offset: 3px; }
.mobile-workspace .mobile-kicker { margin: 0 0 6px; color: var(--accent); font-size: .75rem; font-weight: 750; letter-spacing: .08em; }
.mobile-workspace .mobile-header {
  margin: 0 0 18px;
  padding: 4px 0 14px;
  border-bottom: 1px solid var(--line);
}
.mobile-workspace .mobile-home-header { padding-top: 4px; }
.mobile-workspace .mobile-home-header h1 { max-width: 12em; margin-bottom: 9px; font-size: clamp(2rem, 8.4vw, 2.65rem); line-height: 1.08; letter-spacing: -.04em; }
.mobile-workspace .mobile-home-summary { color: var(--muted); font-size: .9375rem; }
.mobile-workspace .mobile-request-summary { display: -webkit-box; margin-bottom: 10px; overflow: hidden; color: var(--ink); font-size: .9375rem; line-height: 1.55; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.mobile-workspace .mobile-request-meta { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; }
.mobile-workspace .mobile-request-meta .meta { margin: 0; }
.mobile-workspace .mobile-header .meta { color: var(--muted); }
.mobile-workspace .mobile-header p:last-child { margin-bottom: 0; }
.mobile-workspace .mobile-header .mobile-back { color: var(--accent); }
.mobile-workspace .mobile-back { display: inline-flex; align-items: center; min-height: 44px; font-weight: 600; text-decoration: none; transition: transform var(--feedback), background-color var(--feedback); }
.mobile-workspace .mobile-card {
  box-sizing: border-box;
  min-width: 0;
  padding: 15px;
  margin: 0 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  overflow-wrap: anywhere;
}
.mobile-workspace .mobile-card > :last-child { margin-bottom: 0; }
.mobile-workspace .mobile-list { list-style: none; margin: 0; padding: 0; }
.mobile-workspace .mobile-list .mobile-card { margin-bottom: 10px; }
.mobile-workspace .mobile-list .mobile-item { padding: 0; }
.mobile-workspace .mobile-item-link {
  display: block;
  min-height: 44px;
  padding: 16px;
  border-radius: var(--radius);
  color: var(--ink);
  text-decoration: none;
  transition: transform var(--feedback), background-color var(--feedback);
}
.mobile-workspace .mobile-item-link p:last-child { margin: 0; }
.mobile-workspace .mobile-row { display: flex; align-items: center; justify-content: space-between; gap: 8px 12px; flex-wrap: wrap; margin: 0 0 7px; }
.mobile-workspace .mobile-row h3 { flex: 1 1 6em; margin: 0; color: var(--ink); font-size: 1.125rem; line-height: 1.4; }
.mobile-workspace .mobile-row:last-child { margin-bottom: 0; }
.mobile-workspace .mobile-chevron { font-size: 1.5rem; line-height: 1; color: var(--muted); }
.mobile-workspace .mobile-group { margin: 0 0 26px; }
.mobile-workspace .mobile-group-heading { display: flex; align-items: baseline; gap: 9px; margin: 0 2px 9px; }
.mobile-workspace .mobile-group-heading h2 { margin: 0; }
.mobile-workspace .mobile-count { margin-inline-start: 8px; font-size: .875rem; font-weight: 400; color: var(--muted); }
.mobile-workspace .mobile-group .mobile-list { overflow: hidden; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
.mobile-workspace .mobile-group .mobile-item { margin: 0; border: 0; border-radius: 0; background: transparent; }
.mobile-workspace .mobile-group .mobile-item + .mobile-item { border-top: 1px solid var(--line); }
.mobile-workspace .mobile-home-recent { margin: 0 0 24px; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
.mobile-workspace .mobile-home-recent > summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 52px; padding: 0 2px; color: var(--ink); font-weight: 700; list-style-position: inside; }
.mobile-workspace .mobile-home-recent > summary span { display: grid; place-items: center; min-width: 26px; height: 26px; border-radius: 999px; background: var(--tint); color: var(--accent-ink); font-size: .8125rem; }
.mobile-workspace .mobile-home-recent[open] { padding-bottom: 2px; }
.mobile-workspace .mobile-home-recent[open] > summary { margin-bottom: 12px; border-bottom: 1px solid var(--line); }
.mobile-workspace .mobile-letter section + section { border-top: 1px solid var(--line); margin-top: 16px; padding-top: 16px; }
.mobile-workspace .mobile-letter ul { margin: 0; padding-inline-start: 1.25em; }
.mobile-workspace .mobile-letter { padding: clamp(16px, 4vw, 28px); }
.mobile-workspace .mobile-nav { border-top: 1px solid var(--line); padding-top: 14px; }
.mobile-workspace .mobile-nav :is(.mobile-link,button) { background: transparent; border-color: transparent; text-decoration: underline; text-underline-offset: 4px; }

.mobile-workspace .mobile-state { display: inline-block; border-radius: 999px; background: var(--tint); color: var(--accent-ink); padding: 3px 10px; font-size: .8125rem; font-weight: 700; line-height: 1.4; }

.mobile-workspace .mobile-warning { background: var(--warning); border-color: var(--warning-line); color: var(--warning-ink); }
.mobile-workspace .mobile-success { background: var(--success); border-color: var(--success-line); color: var(--success-ink); }
.mobile-workspace .mobile-warning .mobile-state { background: #ffe2d0; color: var(--warning-ink); }
.mobile-workspace .mobile-settings-overview { padding: 18px; background: linear-gradient(145deg,var(--surface-strong),var(--accent-wash)); }
.mobile-workspace .mobile-settings-connection { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 7px; margin: 12px 0; }
.mobile-workspace .mobile-settings-connection > div { display: grid; gap: 2px; padding: 9px 10px; border: 1px solid var(--line); border-radius: var(--radius-small); background: color-mix(in srgb,var(--surface) 80%,transparent); }
.mobile-workspace .mobile-settings-connection span { color: var(--muted); font-size: .75rem; }
.mobile-workspace .mobile-settings-connection strong { color: var(--success-ink); font-size: .875rem; }
.mobile-workspace .mobile-settings-count { display: flex; align-items: baseline; gap: 7px; margin: 10px 0 12px; color: var(--muted); }
.mobile-workspace .mobile-settings-count strong { color: var(--ink); font-size: 2rem; line-height: 1; letter-spacing: -.04em; }
.mobile-workspace .mobile-settings-count span { margin-inline-start: auto; font-size: .8125rem; }
.mobile-workspace .mobile-settings-defaults { display: flex; flex-wrap: wrap; gap: 5px 12px; padding: 11px 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); color: var(--muted); font-size: .875rem; }
.mobile-workspace .mobile-settings-defaults strong { color: var(--ink); }
.mobile-workspace .mobile-settings-next { display: grid; gap: 3px; margin: 13px 0 8px; line-height: 1.5; }
.mobile-workspace .mobile-settings-next strong { color: var(--accent); font-size: .8125rem; }
.mobile-workspace .mobile-settings-attention .mobile-list { border-color: var(--warning-line); }
.mobile-workspace .mobile-settings-attention .mobile-capability-item { padding: 13px 15px; border: 0; background: var(--surface); }
.mobile-workspace .mobile-settings-optional { padding: 15px; }
.mobile-workspace .mobile-settings-optional > p { color: var(--muted); line-height: 1.55; }
.mobile-workspace .mobile-settings-optional-details { margin-top: 8px; }
.mobile-workspace .mobile-settings-catalog { display: grid; gap: 8px; }
.mobile-workspace .mobile-settings-catalog > .mobile-group-heading { margin-bottom: 1px; }
.mobile-workspace .mobile-capability-category { margin: 0; border: 1px solid var(--line); border-radius: var(--radius-small); background: var(--surface); overflow: hidden; }
.mobile-workspace .mobile-capability-category > summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 52px; padding: 0 14px; color: var(--ink); list-style-position: inside; }
.mobile-workspace .mobile-capability-category > summary span { color: var(--muted); font-size: .8125rem; font-weight: 500; }
.mobile-workspace .mobile-capability-category[open] > summary { border-bottom: 1px solid var(--line); }
.mobile-workspace .mobile-capability-list { list-style: none; margin: 0; padding: 0; }
.mobile-workspace .mobile-capability-item { padding: 11px 14px; }
.mobile-workspace .mobile-capability-item + .mobile-capability-item { border-top: 1px solid var(--line); }
.mobile-workspace .mobile-capability-item .mobile-row { margin-bottom: 3px; }
.mobile-workspace .mobile-capability-item h3,.mobile-workspace .mobile-capability-item strong { margin: 0; font-size: .9375rem; line-height: 1.4; }
.mobile-workspace .mobile-capability-item p { color: var(--muted); font-size: .8125rem; line-height: 1.5; }
.mobile-workspace .mobile-login-header { margin-bottom: 16px; }
.mobile-workspace .mobile-login-card { display: grid; gap: 12px; padding: 18px; background: linear-gradient(145deg,var(--surface-strong),var(--accent-wash)); }
.mobile-workspace .mobile-login-card .mobile-row { margin-bottom: 0; }
.mobile-workspace .mobile-login-card label { font-weight: 700; }
.mobile-workspace .mobile-login-card input { margin: 0; }
.mobile-workspace .mobile-login-primary { width: 100%; }
.mobile-workspace .mobile-login-steps { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; border: 1px solid var(--line); border-radius: var(--radius-small); background: var(--surface); }
.mobile-workspace .mobile-login-steps li { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 48px; padding: 0 12px; color: var(--muted); }
.mobile-workspace .mobile-login-steps li + li { border-top: 1px solid var(--line); }
.mobile-workspace .mobile-login-steps span { font-size: .875rem; }
.mobile-workspace .mobile-login-steps strong { color: var(--ink); font-size: .875rem; }
.mobile-workspace .mobile-login-steps .is-ready { color: var(--success-ink); }
.mobile-workspace .mobile-login-steps .is-ready strong { color: var(--success-ink); }
.mobile-workspace .mobile-login-steps .is-checking strong { color: var(--accent); }
.mobile-workspace .mobile-login-steps .is-blocked strong { color: var(--warning-ink); }
.mobile-workspace .mobile-onboarding-note { margin-top: 4px; padding: 0 2px; }
.mobile-workspace .mobile-onboarding-note > summary { color: var(--accent); font-weight: 700; }
.mobile-workspace .mobile-danger { width: 100%; border-color: var(--warning-line); background: var(--warning); color: var(--warning-ink); font-weight: 700; }
.mobile-workspace .mobile-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.mobile-workspace .mobile-nav { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 8px; margin-top: 16px; }
.mobile-workspace .mobile-nav > * { text-align: center; justify-content: center; }
.mobile-workspace button,.mobile-workspace input,.mobile-workspace select,.mobile-workspace textarea,.mobile-workspace .mobile-link {
  box-sizing: border-box;
  min-height: 48px;
  max-width: 100%;
  padding: 10px 14px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-small);
  background: var(--surface);
  color: var(--accent);
  font: inherit;
  font-weight: 700;
  transition: transform var(--feedback), background-color var(--feedback), border-color var(--feedback), color var(--feedback);
}
.mobile-workspace textarea {
  display: block;
  width: 100%;
  min-height: 11rem;
  margin: 8px 0 12px;
  resize: vertical;
  color: var(--ink);
  background: var(--page);
  font-weight: 400;
  line-height: 1.6;
}
.mobile-workspace input {
  display: block;
  width: 100%;
  min-width: 0;
  color: var(--ink);
  background: var(--page);
  font-weight: 400;
}
.mobile-workspace .mobile-conversation-reader > label,
.mobile-workspace .mobile-conversation-reader > select,
.mobile-workspace .mobile-conversation-reader > .mobile-primary {
  width: 100%;
}
.mobile-workspace .mobile-conversation-reader > label {
  display: block;
  margin-bottom: 5px;
}
.mobile-workspace .mobile-range-presets { margin: 10px 0; }
.mobile-workspace .mobile-range-presets button { flex: 1 1 130px; }
.mobile-workspace .mobile-conversation-range { margin: 10px 0; }
.mobile-workspace .mobile-conversation-range div { grid-template-columns: 3.25em minmax(0,1fr); align-items: center; }
.mobile-workspace .mobile-conversation-message + .mobile-conversation-message { margin-top: 10px; }
.mobile-workspace .mobile-conversation-message .meta { margin-bottom: 6px; }
.mobile-workspace .mobile-conversation-content { white-space: pre-wrap; overflow-wrap: anywhere; }
.mobile-workspace .mobile-reply-compose { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--pi-border); }
.mobile-workspace .mobile-reply-compose label { display: grid; gap: 8px; font-weight: 650; }
.mobile-workspace .mobile-reply-compose textarea { width: 100%; min-height: 92px; resize: vertical; }
.mobile-workspace #pi-conversation-more { margin-top: 10px; }
.mobile-workspace .mobile-agent-entry { display: grid; gap: 14px; margin: 0 0 22px; padding: 18px; border-radius: var(--radius); background: var(--accent-ink); color: #fff; box-shadow: 0 18px 34px -30px #241f22; }
.mobile-workspace .mobile-agent-entry-copy { display: grid; grid-template-columns: 42px minmax(0,1fr); align-items: start; gap: 12px; }
.mobile-workspace .mobile-agent-mark { display: grid; place-items: center; width: 42px; height: 42px; border: 1px solid #ffffff55; border-radius: 50%; color: #fff; font-size: .875rem; font-weight: 800; letter-spacing: -.03em; }
.mobile-workspace .mobile-agent-entry h2 { margin: 0 0 3px; font-size: 1.25rem; letter-spacing: -.015em; }
.mobile-workspace .mobile-agent-entry p { max-width: 32em; margin: 0; color: #eee4e9; font-size: .9375rem; line-height: 1.55; }
.mobile-workspace .mobile-agent-entry .mobile-primary { width: 100%; margin-top: 0; border-color: #fff; background: #fff; color: var(--accent-ink); }
.mobile-workspace .mobile-agent-launch { justify-content: space-between; }
.mobile-workspace .mobile-prompt-group .mobile-list { display: block; overflow: hidden; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
.mobile-workspace .mobile-prompt-list > li + li { border-top: 1px solid var(--line); }
.mobile-workspace .mobile-prompt-heading { margin: 16px 2px 8px; color: var(--muted); font-size: .8125rem; letter-spacing: .04em; }
.mobile-workspace .mobile-prompt-card { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 5px 12px; margin: 0; border: 0; border-radius: 0; background: transparent; color: var(--ink); text-decoration: none; }
.mobile-workspace .mobile-prompt-card .mobile-state { grid-column: 1; justify-self: start; }
.mobile-workspace .mobile-prompt-card strong { grid-column: 1; font-size: 1rem; line-height: 1.45; }
.mobile-workspace .mobile-prompt-card .meta { grid-column: 1; margin: 0; }
.mobile-workspace .mobile-prompt-open { grid-column: 2; grid-row: 1 / span 3; align-self: center; color: var(--accent-ink); font-size: .8125rem; font-weight: 650; }
.mobile-workspace .mobile-visually-hidden { position: absolute !important; width: 1px !important; height: 1px !important; padding: 0 !important; margin: -1px !important; overflow: hidden !important; clip-path: inset(50%) !important; white-space: nowrap !important; border: 0 !important; }
.mobile-workspace .mobile-agent-compose button { width: 100%; }
.mobile-workspace .mobile-agent-compose textarea { min-height: 9rem; padding: 14px; border-color: var(--line); background: var(--surface-strong); font-size: 1rem; line-height: 1.55; }
.mobile-workspace .mobile-agent-compose textarea::placeholder { color: #8b8186; opacity: 1; }
.mobile-workspace .mobile-agent-compose-bar { display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: center; gap: 8px 12px; margin-top: 12px; }
.mobile-workspace .mobile-agent-attachment-actions { display: flex; align-items: center; gap: 4px 14px; flex-wrap: wrap; }
.mobile-workspace .mobile-agent-compose-bar > #pi-agent-send { width: auto; min-width: 7.5rem; margin: 0; }
.mobile-workspace .mobile-agent-reuse { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; }
.mobile-workspace .mobile-agent-reuse input { width: 1rem; min-height: 1rem; margin: 0; accent-color: var(--accent); }
.mobile-workspace .mobile-agent-images,.mobile-workspace .mobile-agent-files { min-width: 0; }
.mobile-workspace :is(.mobile-image-picker,.mobile-file-picker) { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 44px; padding: 6px 10px; border-radius: 8px; color: var(--accent); font-weight: 700; cursor: pointer; }
.mobile-workspace :is(.mobile-image-picker,.mobile-file-picker):active { background: var(--tint); }
.mobile-workspace :is(.mobile-image-picker,.mobile-file-picker) small { color: var(--muted); font-size: .8125rem; font-weight: 500; }
.mobile-workspace :is(.mobile-image-input,.mobile-file-input) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.mobile-workspace :is(.mobile-image-input,.mobile-file-input):focus-visible + label { outline: 2px solid var(--accent); outline-offset: 2px; }
.mobile-workspace :is(.mobile-agent-image-preview,.mobile-agent-file-preview) { margin-top: 3px; padding: 9px 11px; border-left: 3px solid var(--accent); border-radius: 0 var(--radius-small) var(--radius-small) 0; background: var(--page); color: var(--muted); font-size: .875rem; line-height: 1.5; overflow-wrap: anywhere; }
.mobile-workspace :is(.mobile-agent-image-preview,.mobile-agent-file-preview)[hidden] { display: none; }
.mobile-workspace .mobile-agent-selection { list-style: none; margin: 0; padding: 0; }
.mobile-workspace .mobile-agent-selection li { display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: center; gap: 8px; }
.mobile-workspace .mobile-agent-selection-actions { display: flex; flex-wrap: wrap; justify-content: end; }
.mobile-workspace .mobile-agent-selection button { width: auto; min-height: 44px; padding-inline: 8px; color: var(--accent); }
.mobile-workspace .mobile-agent-image-gallery { display: grid; grid-template-columns: repeat(auto-fit,minmax(132px,1fr)); gap: 9px; }
.mobile-workspace .mobile-agent-image-gallery a { display: block; overflow: hidden; border: 1px solid var(--line); border-radius: var(--radius-small); background: var(--page); }
.mobile-workspace .mobile-agent-image-gallery img { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: cover; }
.mobile-workspace .mobile-agent-outputs-card .mobile-agent-image-gallery img { object-fit: contain; }
.mobile-workspace .mobile-result-image img { display: block; max-width: 100%; height: auto; margin: 0 auto 12px; }
.mobile-workspace .mobile-table-preview { min-width: 0; }
.mobile-workspace .mobile-table-scroll { max-width: 100%; overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius-small); }
.mobile-workspace .mobile-data-table { width: 100%; border-collapse: collapse; font-size: .875rem; font-variant-numeric: tabular-nums; }
.mobile-workspace .mobile-data-table :is(th,td) { box-sizing: border-box; padding: 8px 10px; border-bottom: 1px solid var(--line); min-width: clamp(4rem,17vw,5rem); max-width: 16rem; text-align: start; vertical-align: top; white-space: pre-wrap; overflow-wrap: anywhere; }
.mobile-workspace .mobile-data-table thead { background: var(--tint); color: var(--accent-ink); }
.mobile-workspace .mobile-data-table tr > :first-child { min-width: 2.5rem; text-align: end; }
.mobile-workspace .mobile-data-table tbody th { color: var(--muted); font-weight: 500; }
.mobile-workspace .mobile-data-table tbody tr:nth-child(even) { background: var(--page-glow); }
.mobile-workspace .mobile-table-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0 14px; }
.mobile-workspace .mobile-table-actions a { display: inline-flex; align-items: center; min-height: 44px; }
.mobile-workspace .mobile-preview-jump { margin-block: 8px 12px; }
.mobile-workspace .mobile-preview-jump summary { min-height: 44px; align-content: center; }
.mobile-workspace .mobile-preview-jump form { display: flex; flex-wrap: wrap; align-items: end; gap: 8px; }
.mobile-workspace .mobile-preview-jump label { display: grid; flex: 1 1 6rem; min-width: 0; gap: 4px; }
.mobile-workspace .mobile-file-list { margin-top: 10px; }
.mobile-workspace .mobile-file-link { display: grid; gap: 3px; min-height: 48px; padding: 12px 13px; color: var(--ink); text-decoration: none; }
.mobile-workspace .mobile-file-link span { color: var(--muted); font-size: .8125rem; overflow-wrap: anywhere; }
.mobile-workspace .mobile-file-link small { color: var(--accent); font-size: .8125rem; font-weight: 700; }
.mobile-workspace .mobile-archive-entry.is-protected { display: grid; gap: 3px; min-height: 48px; padding: 12px 13px; color: var(--muted); }
.mobile-workspace .mobile-archive-entry.is-protected span,.mobile-workspace .mobile-archive-entry.is-protected small { font-size: .8125rem; }
.mobile-workspace .mobile-media-preview { gap: 10px; }
.mobile-workspace .mobile-media-preview audio, .mobile-workspace .mobile-media-preview video { width: 100%; max-height: 360px; border-radius: 8px; background: var(--ink); }
.mobile-workspace .mobile-media-download { width: fit-content; min-height: 40px; padding: 9px 12px; border: 1px solid var(--line); border-radius: 9px; color: var(--accent-ink); font-weight: 700; text-decoration: none; }
.mobile-workspace .mobile-text-continuation { display: grid; justify-items: start; gap: 6px; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); }
.mobile-workspace .mobile-text-continuation button { min-height: 40px; padding: 8px 12px; }
.mobile-workspace .mobile-prompt-pick { min-height: 44px; padding: 10px 12px; border-color: var(--line); background: var(--page); color: var(--ink); font-size: .9375rem; line-height: 1.45; text-align: start; }
.mobile-workspace .mobile-proposal-detail { border-color: var(--accent); background: linear-gradient(160deg,var(--surface-strong),var(--tint)); }
.mobile-workspace .mobile-proposal-detail > h2 { margin: 12px 0 4px; color: var(--ink); font-size: 1.45rem; letter-spacing: -.015em; }
.mobile-workspace .mobile-proposal-detail h3 { margin: 18px 0 7px; color: var(--accent-ink); font-size: .8125rem; letter-spacing: .04em; }
.mobile-workspace .mobile-proposal-facts,.mobile-workspace .mobile-proposal-steps { display: grid; gap: 7px; margin: 0; padding-inline-start: 1.35rem; }
.mobile-workspace .mobile-proposal-facts li,.mobile-workspace .mobile-proposal-steps li { padding-inline-start: 2px; line-height: 1.5; }
.mobile-workspace .mobile-proposal-steps { counter-reset: proposal-step; list-style: none; padding-inline-start: 0; }
.mobile-workspace .mobile-proposal-steps li { position: relative; min-height: 30px; padding: 5px 0 5px 38px; border-top: 1px solid var(--line); }
.mobile-workspace .mobile-proposal-steps li::before { counter-increment: proposal-step; content: counter(proposal-step); position: absolute; inset-inline-start: 0; top: 5px; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: var(--accent); color: #fff; font-size: .75rem; font-weight: 700; }
.mobile-workspace .mobile-proposal-boundary { margin: 14px 0 10px; padding: 11px 12px; border-left: 3px solid var(--accent); background: var(--surface-strong); color: var(--muted); font-size: .875rem; line-height: 1.55; }
.mobile-workspace .mobile-proposal-detail .mobile-primary { width: 100%; }
.mobile-workspace .mobile-proposal-detail .mobile-prompt-pick { margin-top: 8px; }
.mobile-workspace .mobile-agent-compose .mobile-agent-handoff { margin: 0 0 12px; border-top: 1px solid var(--line); }
.mobile-workspace .mobile-agent-handoff select { width: 100%; min-width: 0; }
.mobile-workspace .mobile-agent-settings { margin: 0 0 12px; border-top: 1px solid var(--line); }
.mobile-workspace .mobile-agent-settings > summary { display: flex; align-items: center; gap: 8px; min-height: 52px; color: var(--ink); cursor: pointer; list-style: none; }
.mobile-workspace .mobile-agent-settings > summary::-webkit-details-marker { display: none; }
.mobile-workspace .mobile-agent-settings > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 8px; }
.mobile-workspace .mobile-agent-settings-value { display: grid; min-width: 0; line-height: 1.25; }
.mobile-workspace .mobile-agent-settings-value small { color: var(--muted); font-size: .6875rem; font-weight: 650; letter-spacing: .04em; }
.mobile-workspace .mobile-agent-settings-value strong { overflow: hidden; color: var(--ink); font-size: .875rem; font-weight: 720; text-overflow: ellipsis; white-space: nowrap; }
.mobile-workspace .mobile-agent-settings-value + .mobile-agent-settings-value { padding-inline-start: 8px; border-inline-start: 1px solid var(--line); }
.mobile-workspace .mobile-agent-settings-chevron { margin-inline-start: auto; color: var(--accent); font-size: 1.1rem; transition: transform 170ms var(--feedback); }
.mobile-workspace .mobile-agent-settings[open] .mobile-agent-settings-chevron { transform: rotate(180deg); }
.mobile-workspace .mobile-agent-settings-body { display: grid; gap: 16px; padding: 6px 0 14px; }
.mobile-workspace .mobile-agent-settings-group { min-width: 0; margin: 0; padding: 0; border: 0; }
.mobile-workspace .mobile-agent-settings-group legend { display: grid; gap: 2px; width: 100%; margin-bottom: 8px; color: var(--ink); font-size: .875rem; font-weight: 720; }
.mobile-workspace .mobile-agent-settings-group legend small { color: var(--muted); font-size: .75rem; font-weight: 500; }
.mobile-workspace .mobile-agent-model-options { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 8px; }
.mobile-workspace .mobile-agent-quota { display: flex; align-items: baseline; flex-wrap: wrap; gap: 3px 10px; margin-top: 10px; padding: 8px 0 0; border-top: 1px solid var(--line); color: var(--muted); font-size: .75rem; }
.mobile-workspace .mobile-agent-quota strong { margin-inline-start: auto; color: var(--ink); font-weight: 650; }
.mobile-workspace .mobile-agent-quota small { flex-basis: 100%; text-align: end; font-size: inherit; }
.mobile-workspace .mobile-agent-thinking-options { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); gap: 7px; }
.mobile-workspace .mobile-agent-setting-option { position: relative; display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 46px; padding: 9px 10px; border: 1px solid var(--line); border-radius: var(--radius-small); background: var(--page); color: var(--ink); cursor: pointer; }
.mobile-workspace .mobile-agent-setting-option[hidden] { display: none; }
.mobile-workspace .mobile-agent-setting-option input { flex: 0 0 auto; width: 16px; height: 16px; min-height: 16px; margin: 0; padding: 0; border: 0; border-radius: 50%; background: transparent; accent-color: var(--accent); }
.mobile-workspace .mobile-agent-setting-option span { display: grid; min-width: 0; gap: 2px; }
.mobile-workspace .mobile-agent-setting-option strong { overflow-wrap: anywhere; font-size: .875rem; }
.mobile-workspace .mobile-agent-setting-option small { color: var(--muted); font-size: .75rem; }
.mobile-workspace .mobile-agent-thinking-options .mobile-agent-setting-option { justify-content: center; padding-inline: 7px; }
.mobile-workspace .mobile-agent-setting-option:has(input:checked) { border-color: var(--accent); background: var(--accent-wash); box-shadow: inset 0 0 0 1px var(--accent); }
.mobile-workspace .mobile-agent-setting-option:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
.mobile-workspace .mobile-agent-settings-body > .mobile-prompt-pick,.mobile-workspace .mobile-agent-settings-body > .meta { margin: 0; }
.mobile-workspace .mobile-agent-settings-body > .meta { color: var(--muted); font-size: .8125rem; line-height: 1.45; }
.mobile-workspace :is(.mobile-agent-handoff,.mobile-agent-original) > summary { min-height: 48px; color: var(--accent); }
.mobile-workspace .mobile-agent-original { margin-top: 0; }
.mobile-workspace .mobile-agent-queue-clear { margin-top: 8px; border-color: var(--line-strong); background: var(--surface-strong); color: var(--ink); }
.mobile-workspace .mobile-agent-active-actions { padding-block: 0; }
.mobile-workspace .mobile-agent-supplement { margin: 0; }
.mobile-workspace .mobile-agent-supplement > summary { color: var(--accent); font-weight: 700; }
.mobile-workspace .mobile-agent-supplement[open] { padding: 4px 0 10px; }
.mobile-workspace .mobile-agent-supplement textarea { min-height: 7rem; }
.mobile-workspace .mobile-agent-active-actions > .mobile-agent-stop { width: 100%; margin: 6px 0 0; }
.mobile-workspace .mobile-agent-stop { margin-top: 8px; background: transparent; color: var(--warning-ink); border-color: var(--warning-line); }
.mobile-workspace .mobile-agent-compose #pi-status:not(:empty) { margin: 10px 0 0; }
.mobile-workspace .mobile-agent-live-response { border-color: var(--line-strong); }
.mobile-workspace .mobile-agent-live-status { display: flex; align-items: center; gap: 9px; min-height: 1.7em; color: var(--accent); font-size: .9375rem; font-weight: 650; }
.mobile-workspace .mobile-agent-live-status::before { content: ""; flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; background: currentColor; animation: mobile-agent-pulse 1.6s ease-in-out infinite; }
.mobile-workspace .mobile-agent-live-status:empty { display: none; }
.mobile-workspace :is(.mobile-proposal-preparation, .mobile-proposal-revision-progress) progress { display: block; inline-size: 100%; block-size: 8px; margin: 8px 0 12px; accent-color: var(--accent); }
.mobile-workspace .mobile-proposal-preparation ol { margin: 0; padding-inline-start: 1.5em; }
.mobile-workspace .mobile-proposal-preparation li + li { margin-block-start: 6px; }
.mobile-workspace .mobile-delegation-progress { display: grid; gap: 8px; margin: 12px 0; }
.mobile-workspace .mobile-delegation-progress ol { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); gap: 5px; margin: 0; padding: 0; list-style: none; }
.mobile-workspace .mobile-delegation-progress li { min-width: 0; padding: 7px 5px 6px; border-top: 3px solid var(--line-strong); color: var(--muted); font-size: .6875rem; line-height: 1.25; text-align: center; overflow-wrap: anywhere; }
.mobile-workspace .mobile-delegation-progress li[data-step-state="completed"] { border-color: var(--success-line); color: var(--success-ink); }
.mobile-workspace .mobile-delegation-progress li[data-step-state="current"] { border-color: var(--accent); background: var(--accent-wash); color: var(--accent-ink); font-weight: 720; }
.mobile-workspace .mobile-proposal-step-label { color: var(--muted); font-size: .8125rem; white-space: nowrap; }
.mobile-workspace [data-step-state="running"] .mobile-proposal-step-label { color: var(--accent); font-weight: 650; }
.mobile-workspace [data-step-state="completed"] .mobile-proposal-step-label { color: var(--success-ink); }
.mobile-workspace .mobile-agent-live-history { margin: 2px 0 0; color: var(--muted); font-size: .875rem; line-height: 1.5; }
.mobile-workspace .mobile-agent-live-history[hidden] { display: none; }
.mobile-workspace .mobile-agent-live-queue { margin: 10px 0 0; padding: 10px 12px; border-left: 3px solid var(--accent); border-radius: 0 var(--radius-small) var(--radius-small) 0; background: var(--accent-wash); color: var(--accent-ink); font-size: .875rem; }
.mobile-workspace .mobile-agent-live-queue[hidden] { display: none; }
.mobile-workspace .mobile-agent-live-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.mobile-workspace .mobile-agent-live-text:empty { display: none; }
.mobile-workspace .mobile-agent-live-text.is-streaming:not(.has-markdown)::after,
.mobile-workspace .mobile-agent-live-text.is-streaming.has-markdown > :is(p,h1,h2,h3,h4,h5,h6):last-child::after { content: ""; display: inline-block; width: .42em; height: 1.05em; margin-left: .18em; border-radius: 1px; background: currentColor; vertical-align: -.14em; animation: mobile-agent-stream-caret 1s steps(1,end) infinite; }
.mobile-workspace .mobile-agent-live-text.has-markdown { white-space: normal; }
.mobile-workspace .mobile-agent-stream-tail { white-space: pre-wrap; overflow-wrap: anywhere; }
.mobile-workspace .mobile-agent-live-latest { position: fixed; inset-inline-end: 18px; bottom: calc(18px + env(safe-area-inset-bottom)); z-index: 20; min-height: 48px; max-width: calc(100vw - 28px); padding: 9px 15px; border-color: var(--accent-ink); background: var(--accent-ink); color: #fff; white-space: nowrap; box-shadow: 0 8px 24px rgb(36 24 43 / 22%); }
.mobile-workspace .mobile-agent-live-latest[hidden] { display: none; }
.mobile-workspace .mobile-agent-refresh { display: inline-flex; align-items: center; min-height: 44px; margin-top: 2px; font-weight: 650; }
.mobile-workspace .mobile-agent-refresh[hidden] { display: none; }
.mobile-workspace .mobile-agent-response { border-color: var(--line); background: var(--surface-strong); }
.mobile-workspace .mobile-agent-response h2 { color: var(--muted); font-size: .8125rem; font-weight: 700; letter-spacing: .05em; }
.mobile-workspace .mobile-markdown { color: var(--ink); line-height: 1.65; overflow-wrap: anywhere; }
.mobile-workspace .mobile-markdown > :first-child { margin-top: 0; }
.mobile-workspace .mobile-markdown > :last-child { margin-bottom: 0; }
.mobile-workspace .mobile-markdown :is(p,ul,ol,blockquote,pre,.mobile-markdown-table) { margin: 0 0 .9em; }
.mobile-workspace .mobile-markdown :is(h1,h2,h3,h4) { margin: 1.2em 0 .45em; color: var(--ink); line-height: 1.3; letter-spacing: -.015em; }
.mobile-workspace .mobile-markdown h1 { font-size: 1.35rem; }
.mobile-workspace .mobile-markdown h2 { font-size: 1.15rem; }
.mobile-workspace .mobile-markdown :is(h3,h4) { font-size: 1rem; }
.mobile-workspace .mobile-markdown :is(ul,ol) { padding-inline-start: 1.35em; }
.mobile-workspace .mobile-markdown li + li { margin-top: .3em; }
.mobile-workspace .mobile-markdown a { color: var(--accent); font-weight: 650; text-decoration: underline; text-underline-offset: .16em; }
.mobile-workspace .mobile-markdown blockquote { padding: .15em 0 .15em .9em; border-inline-start: 3px solid var(--accent); color: var(--muted); }
.mobile-workspace .mobile-markdown :not(pre) > code { padding: .12em .34em; border-radius: 5px; background: var(--tint); color: var(--accent-ink); font: .9em ui-monospace,SFMono-Regular,Consolas,monospace; }
.mobile-workspace .mobile-markdown pre { overflow-x: auto; padding: 12px; background: var(--accent-ink); color: #fff; white-space: pre; }
.mobile-workspace .mobile-markdown pre code { padding: 0; background: transparent; color: inherit; font: .86rem/1.55 ui-monospace,SFMono-Regular,Consolas,monospace; }
.mobile-workspace .mobile-markdown-table { max-width: 100%; overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius-small); }
.mobile-workspace .mobile-markdown-table table { width: max-content; min-width: 100%; border-collapse: collapse; font-size: .875rem; }
.mobile-workspace .mobile-markdown-table :is(th,td) { padding: 8px 10px; border-bottom: 1px solid var(--line); text-align: start; vertical-align: top; }
.mobile-workspace .mobile-markdown-table thead { background: var(--tint); }
.mobile-workspace .mobile-markdown-table tr:last-child > * { border-bottom: 0; }
.mobile-workspace .mobile-markdown-image-note { color: var(--muted); font-size: .875rem; }
.mobile-workspace .mobile-step-label { margin: 0 0 4px; color: var(--accent); font-size: .8125rem; font-weight: 700; }
.mobile-workspace .mobile-result-card { border-color: var(--line); }
.mobile-workspace .mobile-agent-next { display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: center; gap: 12px; margin: 2px 0 10px; padding: 14px 0; border-top: 1px solid var(--line); }
.mobile-workspace .mobile-agent-next h2 { margin: 0; font-size: 1rem; }
.mobile-workspace .mobile-agent-next .mobile-primary { white-space: nowrap; }
.mobile-workspace .mobile-agent-forget { margin-top: 14px; padding: 0 15px; }
.mobile-workspace .mobile-agent-forget > summary { color: var(--warning-ink); font-weight: 650; }
.mobile-workspace .mobile-agent-forget[open] { padding-bottom: 15px; }
.mobile-workspace .mobile-technical-details > summary { min-height: 48px; color: var(--muted); font-weight: 650; }
.mobile-workspace .mobile-technical-details .meta { overflow-wrap: anywhere; }
.mobile-workspace .mobile-agent-input-attachments > summary { color: var(--accent); font-weight: 700; }
.mobile-workspace .mobile-agent-input-attachments .mobile-agent-image-gallery { margin-top: 10px; }
.mobile-workspace .mobile-agent-input-attachments .mobile-file-list { margin-top: 10px; }
.mobile-workspace .mobile-evidence-card { padding: 0 15px 14px; }
.mobile-workspace .mobile-evidence-card > summary { min-height: 52px; color: var(--ink); font-weight: 700; }
.mobile-workspace .mobile-evidence-card > summary::marker { color: var(--accent); }
.mobile-workspace .mobile-evidence-card > .meta { margin: 0; }
.mobile-workspace .mobile-artifact-list { margin-top: 14px; }
.mobile-workspace .mobile-artifact { overflow: hidden; border: 1px solid var(--line); border-radius: var(--radius-small); background: var(--surface-strong); }
.mobile-workspace .mobile-artifact + .mobile-artifact { margin-top: 8px; }
.mobile-workspace .mobile-artifact-link { display: block; min-height: 48px; padding: 14px; color: var(--ink); text-decoration: none; transition: transform var(--feedback), background-color var(--feedback); }
.mobile-workspace .mobile-artifact-link .mobile-row { margin-bottom: 4px; }
.mobile-workspace .mobile-artifact-link p { color: var(--muted); font-size: .9375rem; }
.mobile-workspace .mobile-artifact-kind { color: var(--muted); font-size: .8125rem; }
.mobile-workspace .mobile-artifact-action { display: flex; align-items: center; justify-content: space-between; min-height: 32px; color: var(--accent); font-weight: 700; }
.mobile-workspace .mobile-related-conversation > .mobile-artifact-link { padding-bottom: 8px; }
.mobile-workspace .mobile-artifact-secondary { display: flex; align-items: center; min-height: 44px; padding: 0 14px 10px; color: var(--muted); font-size: .875rem; text-decoration: none; }
.mobile-workspace .mobile-artifact-inactive { padding: 14px; background: var(--page); }
.mobile-workspace .mobile-artifact-inactive .mobile-row { margin-bottom: 4px; }
.mobile-workspace .mobile-artifact-inactive p:last-child { margin: 0; color: var(--muted); }
.mobile-workspace button,.mobile-workspace .mobile-link { cursor: pointer; }
.mobile-workspace .mobile-link { display: inline-flex; align-items: center; text-decoration: none; }
.mobile-workspace .mobile-primary,.mobile-workspace .mobile-actions #pi-approve:not(:disabled),.mobile-workspace .mobile-actions #pi-dispatch:not(:disabled),.mobile-workspace button[data-reconcile]:not(:disabled) {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
  border-radius: var(--radius-small);
  box-shadow: 0 8px 20px -16px var(--accent-ink);
}
.mobile-workspace .mobile-commit .mobile-actions > button { flex: 1 1 140px; }
.mobile-workspace .mobile-action-stage { scroll-margin-top: 16px; }
.mobile-workspace .mobile-stages { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 6px; margin: 14px 0 12px; padding: 0; list-style: none; counter-reset: none; }
.mobile-workspace .mobile-stage { display: grid; gap: 4px; min-width: 0; padding: 9px 6px; border-top: 3px solid var(--line); color: var(--muted); font-size: .8125rem; line-height: 1.35; text-align: center; }
.mobile-workspace .mobile-stage > span { display: grid; place-items: center; width: 24px; height: 24px; margin: 0 auto; border: 1px solid var(--line); border-radius: 50%; background: var(--surface); font-size: .75rem; font-weight: 700; }
.mobile-workspace .mobile-stage.is-complete { border-color: var(--success-line); color: var(--ink); }
.mobile-workspace .mobile-stage.is-current { border-color: var(--accent); color: var(--accent); font-weight: 700; }
.mobile-workspace .mobile-stage.is-current > span { border-color: var(--accent); background: var(--accent); color: #fff; }
.mobile-workspace button:disabled { background: #eee9ed; color: var(--muted); border-color: var(--line); cursor: default; }
.mobile-workspace button[aria-busy="true"] { background: var(--tint); border-color: #aba0aa; color: var(--accent); }
.mobile-workspace button[aria-busy="true"]::after { content: ""; display: inline-block; width: 10px; height: 10px; margin-inline-start: 9px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; vertical-align: -1px; animation: mobile-spin 700ms linear infinite; }
.mobile-workspace :is(button:not(:disabled),.mobile-link,.mobile-item-link,.mobile-artifact-link,.mobile-back):active { transform: translateY(1px) scale(.985); transition-duration: 65ms; }
.mobile-workspace :is(button:not(:disabled),.mobile-link,.mobile-artifact-link,a[data-agent-navigation]):active { filter: brightness(.88); }
.mobile-workspace :is(.mobile-item-link,.mobile-artifact-link,.mobile-back)[data-agent-navigation]:is(:active,[aria-busy="true"]) { background-color: var(--tint); }
.mobile-workspace a[data-agent-navigation][aria-busy="true"] { filter: brightness(.88); cursor: progress; }
.mobile-workspace[data-mobile-navigating]::before {
  content: "";
  position: fixed;
  z-index: 2;
  inset: 0 0 auto;
  height: 2px;
  width: min(32vw, 8rem);
  margin-inline: auto;
  background: var(--accent);
  border-radius: 0 0 2px 2px;
  pointer-events: none;
  opacity: 0;
  animation: mobile-navigation-wait 700ms ease-out 140ms infinite alternate;
}
.mobile-workspace .mobile-view-updated { animation: mobile-fade-in 140ms ease-out; }
.mobile-workspace .mobile-view-updated :is(.mobile-home-header,.mobile-agent-entry,.mobile-home-group) { animation: none; }
.mobile-workspace :focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
.mobile-workspace .mobile-fields { margin: 0; display: grid; gap: 6px; }
.mobile-workspace .mobile-fields div { display: grid; grid-template-columns: 3.25em minmax(0,1fr); gap: 8px; }
.mobile-workspace .mobile-fields dt { color: var(--muted); }
.mobile-workspace .mobile-fields dd { margin: 0; overflow-wrap: anywhere; }
.mobile-workspace pre { margin: 0; padding: 0; background: transparent; color: var(--ink); border-radius: 12px; font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; }
.mobile-workspace details { margin: 10px 0 0; color: var(--muted); }
.mobile-workspace summary { min-height: 44px; align-content: center; cursor: pointer; }
.mobile-workspace #pi-status:empty { margin: 0; }
.mobile-workspace #pi-status:not(:empty) { padding: 10px 12px; margin-bottom: 12px; border-radius: 12px; background: var(--tint); animation: mobile-fade-in 160ms ease-out; }
.mobile-workspace #pi-status.error { background: var(--warning); color: var(--warning-ink); }
.mobile-workspace .mobile-success { animation: mobile-fade-in 220ms ease-out; }
.mobile-workspace .mobile-action-updated { animation: mobile-fade-in 150ms ease-out both; }
.mobile-workspace .mobile-home-header,.mobile-workspace .mobile-agent-entry,.mobile-workspace .mobile-home-group { animation: mobile-rise-in 240ms var(--feedback) both; }
.mobile-workspace .mobile-agent-entry { animation-delay: 35ms; }
.mobile-workspace .mobile-home-group { animation-delay: calc(60ms + var(--group-order, 0) * 30ms); }
@keyframes mobile-fade-in { from { opacity: .75; } }
@keyframes mobile-navigation-wait { from { opacity: .65; } to { opacity: 1; } }
@keyframes mobile-navigation-reveal { to { opacity: 1; } }
@keyframes mobile-rise-in { from { opacity: 0; transform: translateY(6px); } }
@keyframes mobile-spin { to { transform: rotate(1turn); } }
@keyframes mobile-agent-pulse { 50% { opacity: .45; transform: scale(.78); } }
@keyframes mobile-agent-stream-caret { 50% { opacity: 0; } }
@media (hover: hover) {
  .mobile-workspace .mobile-item-link:hover { background: var(--tint); }
  .mobile-workspace .mobile-artifact-link:hover { background: var(--tint); }
}
@media (max-width: 360px) {
  .mobile-workspace main { padding-inline: max(14px, env(safe-area-inset-left)); }
  .mobile-workspace .mobile-home-header h1 { font-size: 2.05rem; }
  .mobile-workspace .mobile-agent-entry { padding: 16px; }
  .mobile-workspace .mobile-agent-compose-bar { grid-template-columns: minmax(0,1fr); }
  .mobile-workspace .mobile-agent-compose-bar > #pi-agent-send { width: 100%; }
  .mobile-workspace .mobile-agent-model-options { grid-template-columns: minmax(0,1fr); }
  .mobile-workspace .mobile-agent-settings > summary { gap: 6px; }
  .mobile-workspace .mobile-agent-settings-value strong { max-width: 7.5rem; }
  .mobile-workspace .mobile-agent-live-latest { inset-inline-end: 14px; bottom: calc(14px + env(safe-area-inset-bottom)); }
  .mobile-workspace .mobile-actions { display: grid; grid-template-columns: minmax(0,1fr); }
  .mobile-workspace .mobile-commit .mobile-actions > button { width: 100%; }
}
@media (prefers-contrast: more) {
  .mobile-workspace { --line: #aaa0a6; --line-strong: #81757d; --muted: #51474d; }
}
@media (prefers-reduced-motion: reduce) {
  .mobile-workspace :is(button,input,select,textarea,.mobile-link,.mobile-item-link,.mobile-artifact-link,.mobile-back,#pi-status,.mobile-agent-live-status,.mobile-agent-live-history,.mobile-agent-live-queue,.mobile-success,.mobile-action-updated,.mobile-home-header,.mobile-agent-entry,.mobile-home-group,.mobile-view-updated),.mobile-workspace button[aria-busy="true"]::after,.mobile-workspace .mobile-agent-live-status::before,.mobile-workspace[data-mobile-navigating]::before { transition: none; animation: none; }
  .mobile-workspace[data-mobile-navigating]::before { animation: mobile-navigation-reveal 0s 140ms forwards; }
  .mobile-workspace .mobile-agent-live-text.is-streaming:not(.has-markdown)::after,
  .mobile-workspace .mobile-agent-live-text.is-streaming.has-markdown > :is(p,h1,h2,h3,h4,h5,h6):last-child::after { animation: none; }
  .mobile-workspace :is(button:not(:disabled),.mobile-link,.mobile-item-link,.mobile-artifact-link,.mobile-back):active { transform: none; }
  .mobile-workspace button[aria-busy="true"]::after { content: none; }
}
`;
