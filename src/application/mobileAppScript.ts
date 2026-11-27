/**
 * NEXT-01 切片 2：手机网页的同源客户端。
 *
 * 只调用同源 JSON 路由，不内联密钥、不使用 eval/Function、不访问外部主机。
 * 登录与批准使用标准 WebAuthn；退回与执行使用会话 Cookie + CSRF 头。
 * 脚本内容由 `GET /mobile/app.js` 原样返回。合成测试可运行脚本，
 * 真机浏览器与认证器行为仍需单独验收。
 */
import { createHash } from "node:crypto";
import {
  DELEGATION_PROGRESS_LABELS,
  DELEGATION_PROGRESS_PHASES,
} from "../contracts/agentDelegation.js";
import {
  MOBILE_AGENT_MAX_FILE_BYTES,
  MOBILE_AGENT_MAX_FILES,
  MOBILE_AGENT_MAX_IMAGES,
  MOBILE_AGENT_MAX_IMAGE_BYTES,
  MOBILE_AGENT_NO_PROGRESS_AFTER_MS,
  MOBILE_AGENT_MAX_TOTAL_FILE_BYTES,
  MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES,
} from "../contracts/mobile.js";
import { MOBILE_UPLOAD_CHUNK_BYTES, MOBILE_UPLOAD_MAX_BYTES } from "../contracts/mobileUploads.js";
import { MOBILE_SPEECH_NEXT_HEADER, MOBILE_VOICE_TRANSCRIPTION_PATH } from "../contracts/mobileHttp.js";
import { MOBILE_VOICE_DURATION_MS } from "../contracts/privateAudio.js";

export const MOBILE_CONTEXT_STATUS_LABELS = {
  running: "正在整理上下文",
  compacted: "已整理较早内容",
  failed: "上下文整理未完成",
};

export const MOBILE_WATCH_STATUS_LABELS = {
  enabled: "已开启",
  paused: "已暂停",
  quiet: "静默时段",
};

export const MOBILE_PROPOSAL_STEP_LABELS = {
  pending: "待处理",
  running: "处理中",
  completed: "已完成",
  blocked: "未完成",
};

export const MOBILE_PROPOSAL_REVISION_STAGES = {
  researching: { value: 1, label: "正在按修改意见重新调研" },
  draft_ready: { value: 2, label: "新版草案已生成，等待核对和保存" },
};

export const MOBILE_VIEW_HEADER = "x-pi-view";
export const MOBILE_AGENT_REQUEST_VIEW_VALUE = "agent-request";
export const MOBILE_INLINE_PLAN_VIEWS = {
  plan: { view: "email-plan", ledger: "email_action" },
  "message-plan": { view: "message-plan", ledger: "message_send" },
  "course-submission-plan": { view: "course-submission-plan", ledger: "course_submission" },
} as const;

export const MOBILE_APP_SCRIPT = String.raw`(function () {
  "use strict";
  var CONTEXT_STATUS_LABELS = ${JSON.stringify(MOBILE_CONTEXT_STATUS_LABELS)};
  var WATCH_STATUS_LABELS = ${JSON.stringify(MOBILE_WATCH_STATUS_LABELS)};
  var PROPOSAL_STEP_LABELS = ${JSON.stringify(MOBILE_PROPOSAL_STEP_LABELS)};
  var PROPOSAL_REVISION_STAGES = ${JSON.stringify(MOBILE_PROPOSAL_REVISION_STAGES)};
  var MAX_AGENT_IMAGES = ${MOBILE_AGENT_MAX_IMAGES};
  var MAX_AGENT_IMAGE_BYTES = ${MOBILE_AGENT_MAX_IMAGE_BYTES};
  var MAX_AGENT_TOTAL_IMAGE_BYTES = ${MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES};
  var MAX_AGENT_FILES = ${MOBILE_AGENT_MAX_FILES};
  var MAX_AGENT_FILE_BYTES = ${MOBILE_AGENT_MAX_FILE_BYTES};
  var MAX_AGENT_TOTAL_FILE_BYTES = ${MOBILE_AGENT_MAX_TOTAL_FILE_BYTES};
  var UPLOAD_CHUNK_BYTES = ${MOBILE_UPLOAD_CHUNK_BYTES};
  var MAX_UPLOAD_BYTES = ${MOBILE_UPLOAD_MAX_BYTES};
  var pendingAgentUploads = new WeakMap();
  var AGENT_NO_PROGRESS_AFTER_MS = ${MOBILE_AGENT_NO_PROGRESS_AFTER_MS};
  var page = document.body.getAttribute("data-page") || "";
  var meta = function (name) {
    var element = document.querySelector('meta[name="' + name + '"]');
    return element === null ? "" : (element.getAttribute("content") || "");
  };
  var agentBasePath = "/mobile/agent";
  var csrf = meta("pi-csrf");
  var inlinePlanViews = ${JSON.stringify(MOBILE_INLINE_PLAN_VIEWS)};
  var planMetaNames = ["pi-plan-path", "pi-plan-id", "pi-plan-revision", "pi-approval-id", "pi-draft-state", "pi-dispatch-ready"];
  var inlinePlan, planHeaders, planReceiptId, planStateId;
  var setPlanView = function () {
    inlinePlan = inlinePlanViews[page];
    planHeaders = headersForPlan(inlinePlan);
    planReceiptId = page === "plan" ? "pi-email-receipt" : "pi-plan-receipt";
    planStateId = page === "plan" ? "pi-email-plan-state" : "pi-plan-state";
  };
  var headersForPlan = function (plan) {
    return plan && typeof window.DOMParser === "function"
      ? { ${JSON.stringify(MOBILE_VIEW_HEADER)}: plan.view }
      : undefined;
  };
  setPlanView();
  var status = function (text, isError) {
    var element = document.getElementById("pi-status");
    if (element === null) { return; }
    element.textContent = text;
    element.className = isError ? "error" : "meta";
  };
  var setLoginStep = function (id, label, state) {
    var value = document.getElementById(id);
    if (value === null) { return; }
    value.textContent = label;
    var row = value.parentElement;
    if (row !== null) {
      row.classList.remove("is-ready", "is-checking", "is-blocked");
      if (state) { row.classList.add(state); }
    }
  };
  var setLoginMessage = function (text, isError) {
    var help = document.getElementById("pi-login-help");
    if (help === null) { return; }
    help.textContent = text;
    help.className = isError ? "error" : "meta";
  };
  var showProgress = function (button, label) {
    var originalLabel = button.textContent;
    button.ariaBusy = "true";
    button.textContent = label;
    return function () {
      button.ariaBusy = null;
      if (button.textContent === label) { button.textContent = originalLabel; }
    };
  };
  var runWithProgress = async function (button, label, run) {
    if (button.disabled) { return; }
    button.disabled = true;
    var finished = showProgress(button, label);
    try { await run(); }
    finally { finished(); button.disabled = false; }
  };
  var setAgentContext = function (context) {
    var node = document.getElementById("pi-agent-context");
    if (node === null) { return; }
    var state = context && CONTEXT_STATUS_LABELS[context.compaction];
    var usage = context && Number.isInteger(context.percent)
      ? "上下文 · 约 " + context.percent + "% 已用" : "";
    var text = context && context.compaction === "running" ? state : [usage, state].filter(Boolean).join(" · ");
    if (node.textContent !== text) { node.textContent = text; }
    node.hidden = !text;
  };
  var b64urlToBytes = function (value) {
    var base = String(value).replace(/-/g, "+").replace(/_/g, "/");
    var padded = base + "=".repeat((4 - (base.length % 4)) % 4);
    var raw = atob(padded);
    var bytes = new Uint8Array(raw.length);
    for (var index = 0; index < raw.length; index += 1) {
      bytes[index] = raw.charCodeAt(index);
    }
    return bytes;
  };
  var hexToBytes = function (value) {
    var raw = String(value);
    var bytes = new Uint8Array(raw.length / 2);
    for (var index = 0; index < bytes.length; index += 1) {
      bytes[index] = parseInt(raw.substr(index * 2, 2), 16);
    }
    return bytes;
  };
  var bytesToB64url = function (buffer) {
    var bytes = new Uint8Array(buffer);
    var raw = "";
    for (var index = 0; index < bytes.length; index += 1) {
      raw += String.fromCharCode(bytes[index]);
    }
    return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  var request = async function (path, options) {
    var init = options || {};
    var headers = {};
    var provided = init.headers || {};
    for (var key in provided) {
      if (Object.prototype.hasOwnProperty.call(provided, key)) {
        headers[key] = provided[key];
      }
    }
    if (typeof init.body === "string") {
      headers["content-type"] = "application/json";
    }
    if (csrf) { headers["x-pi-csrf"] = csrf; }
    var response = await fetch(path, {
      method: init.method || "GET",
      credentials: "same-origin",
      headers: headers,
      body: init.body,
      ...(init.signal ? { signal: init.signal } : {})
    });
    var payload = null;
    try { payload = await response.json(); } catch (error) { payload = null; }
    if (!response.ok) {
      var code = payload && payload.error ? payload.error.code : String(response.status);
      throw new Error(code);
    }
    return payload;
  };
  var restoringDeviceSession;
  var restoreDeviceSession = function () {
    if (!restoringDeviceSession) {
      restoringDeviceSession = request("/mobile/tailscale/session", { method: "POST", body: "{}" })
        .then(function (session) {
          if (session && session.csrf_token) { csrf = session.csrf_token; }
        })
        .finally(function () { restoringDeviceSession = undefined; });
    }
    return restoringDeviceSession;
  };
  var assertion = async function (challenge) {
    var credential = await navigator.credentials.get({
      publicKey: {
        challenge: challenge,
        rpId: window.location.hostname,
        timeout: 60000,
        userVerification: "required"
      }
    });
    if (credential === null) { throw new Error("assertion_missing"); }
    var response = credential.response;
    return {
      credential_id: credential.id,
      client_data_json: new TextDecoder("utf-8", { fatal: true }).decode(response.clientDataJSON),
      authenticator_data: bytesToB64url(response.authenticatorData),
      signature: bytesToB64url(response.signature)
    };
  };
  var login = async function () {
    var input = document.getElementById("pi-device-id");
    var deviceId = input === null ? "" : input.value.trim();
    if (!deviceId) { status("请输入设备标识", true); return; }
    status("正在请求登录挑战…");
    var begin = await request("/mobile/login/begin", {
      method: "POST",
      body: JSON.stringify({ device_id: deviceId })
    });
    status("请完成设备验证…");
    var proof = await assertion(b64urlToBytes(begin.challenge));
    await request("/mobile/login/complete", {
      method: "POST",
      body: JSON.stringify({
        challenge_id: begin.challenge_id,
        credential_id: proof.credential_id,
        client_data_json: proof.client_data_json,
        authenticator_data: proof.authenticator_data,
        signature: proof.signature
      })
    });
    window.location.assign("/mobile");
  };
  var tailscaleLogin = async function () {
    var button = document.getElementById("pi-tailscale-login");
    if (button !== null) {
      if (button.getAttribute("data-running") === "true") { return; }
      button.setAttribute("data-running", "true");
      button.disabled = true;
      button.textContent = "正在进入…";
    }
    setLoginStep("pi-login-device-state", "正在检查", "is-checking");
    setLoginStep("pi-login-workspace-state", "等待授权", "");
    setLoginMessage("正在核对这台手机与电脑的授权。", false);
    try {
      await restoreDeviceSession();
      setLoginStep("pi-login-device-state", "已授权", "is-ready");
      setLoginStep("pi-login-workspace-state", "正在打开", "is-ready");
      setLoginMessage("连接已确认，正在打开工作台。", false);
      var resultLink = meta("pi-tailscale-return");
      if (resultLink) {
        var hash = window.location.hash || "";
        var resume = window.location.pathname === resultLink &&
          (hash.startsWith(uploadDraftPrefix) || hash.startsWith(agentAcceptancePrefix)) ? hash : "";
        window.location.replace(resultLink + resume);
      }
      else { window.location.assign("/mobile"); }
    } catch (error) {
      var code = error && error.message ? String(error.message) : "";
      var unpaired = ["device_unpaired", "unauthorized", "forbidden"].indexOf(code) >= 0;
      setLoginStep("pi-login-device-state", unpaired ? "尚未授权" : "检查未完成", "is-blocked");
      setLoginStep("pi-login-workspace-state", "暂停进入", "is-blocked");
      setLoginMessage(
        unpaired
          ? "这台手机尚未获准进入，请在电脑端完成配对后重新识别。"
          : "暂时无法完成连接检查，请确认 Tailscale 已连接后重试。",
        true
      );
      if (button !== null) {
        button.removeAttribute("data-running");
        button.disabled = false;
        button.textContent = "重新识别这台手机";
      }
      throw error;
    }
  };
  var planPath = function () {
    var explicit = meta("pi-plan-path");
    if (explicit) { return explicit; }
    return "/mobile/plans/" + encodeURIComponent(meta("pi-plan-id"));
  };
  var agentAttachments = { images: [], files: [] };
  var agentFileRemovals = 0;
  var disposeUploadDraftRestoration;
  var uncertainAgentRequestId = "";
  var uploadDraftPrefix = "#upload-draft=";
  var agentAcceptancePrefix = "#request-check=";
  var staleUploadHandoff = "";
  var agentUploadPath = function (requestPath, uploadId) { return requestPath + "/uploads/" + uploadId; };
  var restoreUploadDraftOptions = function (options) {
    if (!options) { return ""; }
    var message = "";
    var settings = options.model_settings;
    if (settings && !composeModelEdited) {
      var modelFound = applyComposeModelSettings(settings);
      if (modelFound) { composeModelEdited = true; }
      if (!sameAgentModelSettings(readAgentModelSettings("compose"), settings) ||
          (settings.model_config_revision && settings.model_config_revision !== meta("pi-model-config-revision"))) {
        var picker = document.querySelector('[data-agent-settings="compose"]');
        if (picker) { picker.open = true; }
        message = "模型配置已更新，请核对当前选择。";
      }
    }
    var select = document.getElementById("pi-agent-handoff");
    if (options.handoff && select && !select.value) {
      var value = encodeURIComponent(JSON.stringify(options.handoff));
      var current = nodeArray(select.options).some(function (option) { return option.value === value; });
      if (!current) {
        var option = document.createElement("option");
        option.value = value;
        option.textContent = "原关联项目已变化";
        select.appendChild(option);
        staleUploadHandoff = value;
        message += "请重新选择关联项目或选择不关联。";
      }
      select.value = value;
      var panel = document.getElementById("pi-agent-handoff-panel");
      if (panel) { panel.hidden = false; panel.open = true; }
    }
    return message;
  };
  var restoreAgentUploadDraft = function (renderImages, renderFiles) {
    var marker = window.location.hash || "";
    if (!marker.startsWith(uploadDraftPrefix)) { return; }
    var send = document.getElementById("pi-agent-send");
    var input = document.getElementById("pi-agent-input");
    var initialText = input?.value;
    send.disabled = true;
    var restoring = false;
    var restored = false;
    var tryRestore = async function () {
      if (restoring || restored) { return; }
      restoring = true;
      status("正在恢复附件…");
      try {
        var id = decodeURIComponent(marker.slice(uploadDraftPrefix.length));
        var requestPath = "/mobile/agent/" + encodeURIComponent(id);
        var draftPath = requestPath + "/uploads";
        var draft;
        try {
          draft = await request(draftPath);
        } catch (error) {
          if (error.message !== "unauthenticated") { throw error; }
          await restoreDeviceSession();
          draft = await request(draftPath);
        }
        restored = true;
        window.removeEventListener?.("online", tryRestore);
        if (document.getElementById("pi-agent-send") !== send) { return; }
        if (draft.accepted) {
          window.location.replace(requestPath + "/page");
          return;
        }
        var parent = document.getElementById("pi-agent-parent-request-id")?.value || undefined;
        var matchesEditor = !draft.draft || draft.draft.parent_request_id === parent;
        var recoveredOptionsMessage = "";
        if (matchesEditor && (draft.uploads.length > 0 || draft.draft)) {
          document.getElementById("pi-agent-request-id").value = id;
          if (input && input.value === initialText && draft.draft) { input.value = draft.draft.input; }
          recoveredOptionsMessage = restoreUploadDraftOptions(draft.draft?.options);
          if (draft.uploads.length > 0) {
            clearAgentAttachmentReuse();
            var restoredAttachments = { images: [], files: [] };
            for (var file of draft.uploads) {
              var kind = file.image_mime_type ? "images" : "files";
              restoredAttachments[kind].push({ name: file.name, type: file.image_mime_type || "", size: file.byte_length,
                receivedBytes: file.received_bytes, uploadId: file.upload_id,
                uploadPath: agentUploadPath(requestPath, file.upload_id) });
            }
            agentAttachments.images = restoredAttachments.images.concat(agentAttachments.images);
            agentAttachments.files = restoredAttachments.files.concat(agentAttachments.files);
            renderImages?.();
            renderFiles?.();
          }
        } else {
          window.history.replaceState(window.history.state ?? null, "", window.location.pathname + window.location.search);
        }
        status(recoveredOptionsMessage);
        send.disabled = false;
      } catch (error) {
        if (document.getElementById("pi-agent-send") === send) {
          status("暂时无法恢复附件。重新联网后会再试，也可以刷新页面。", true);
        }
      } finally {
        restoring = false;
      }
    };
    disposeUploadDraftRestoration = function () { window.removeEventListener?.("online", tryRestore); };
    window.addEventListener?.("online", tryRestore);
    void tryRestore();
  };
  var clearAgentAttachmentReuse = function () {
    var reuse = document.getElementById("pi-agent-reuse-attachments");
    if (reuse !== null) { reuse.checked = false; }
  };
  var formatBytes = function (value) {
    if (value >= 1024 * 1024) {
      return (value / (1024 * 1024)).toFixed(1) + " MB";
    }
    return Math.max(1, Math.ceil(value / 1024)) + " KB";
  };
  var agentAttachmentIssue = function (files, images) {
    var maxCount = images ? MAX_AGENT_IMAGES : MAX_AGENT_FILES;
    var maxBytes = images ? MAX_AGENT_IMAGE_BYTES : MAX_UPLOAD_BYTES;
    var maxTotal = images ? MAX_AGENT_TOTAL_IMAGE_BYTES : MAX_UPLOAD_BYTES;
    var unit = images ? " 张图片" : " 个文件";
    if (files.length > maxCount) { return "一次最多添加 " + maxCount + unit; }
    var total = 0;
    for (var index = 0; index < files.length; index += 1) {
      var file = files[index];
      var isImage = /^image\/(jpeg|png|webp)$/.test(file.type);
      if (images && !isImage) { return "请选择 JPEG、PNG 或 WebP 图片"; }
      if (!images && isImage) { return "图片请通过「添加图片」选择"; }
      if (file.size < 1) { return "「" + file.name + "」是空文件，无法添加"; }
      if (file.size > maxBytes) {
        return (images ? "每张图片" : "每个文件") + "不能超过 " + formatBytes(maxBytes);
      }
      total += file.size;
    }
    if (total > maxTotal) {
      return (images ? "图片" : "文件") + "总量不能超过 " + formatBytes(maxTotal);
    }
    return "";
  };
  var wireAgentAttachmentPicker = function (kind, inputId, previewId) {
    var input = document.getElementById(inputId);
    var preview = document.getElementById(previewId);
    var feedback = document.getElementById("pi-agent-attachment-status");
    if (input === null || preview === null || feedback === null) { return; }
    var send = document.getElementById("pi-agent-send");
    var images = kind === "images";
    var showIssue = function (issue) {
      feedback.textContent = issue;
      feedback.hidden = !issue;
    };
    var render = function () {
      var files = agentAttachments[kind];
      preview.hidden = files.length === 0;
      preview.textContent = "";
      if (preview.hidden) { return []; }
      var summary = document.createElement("span");
      var total = files.reduce(function (sum, file) { return sum + file.size; }, 0);
      summary.textContent = files.length + (images ? " 张图片" : " 个文件") + "，共 " + formatBytes(total);
      preview.appendChild(summary);
      var list = document.createElement("ul");
      list.className = "mobile-agent-selection";
      preview.appendChild(list);
      return files.map(function (file, index) {
        var row = document.createElement("li");
        var name = document.createElement("span");
        var incomplete = file.uploadId && file.receivedBytes < file.size;
        name.textContent = file.name + " · " + formatBytes(file.size);
        if (file.uploadId) {
          name.textContent += " · " + (incomplete ? "已上传 " + Math.floor(file.receivedBytes * 100 / file.size) + "%" : "已上传");
        }
        row.appendChild(name);
        var actions = row;
        if (incomplete) {
          actions = document.createElement("span");
          actions.className = "mobile-agent-selection-actions";
          var picker = document.createElement("input");
          picker.type = "file";
          picker.hidden = true;
          var resume = document.createElement("button");
          resume.type = "button";
          resume.textContent = file.source ? "更换原文件" : "选择原文件";
          resume.setAttribute("aria-label", "选择原文件 " + file.name);
          resume.addEventListener("click", function () { if (!send?.disabled) { picker.click(); } });
          picker.addEventListener("change", function () {
            var source = picker.files[0];
            if (!source || send?.disabled) { return; }
            if (source.size !== file.size) { showIssue("请选择此前上传的原文件。"); return; }
            file.source = source;
            showIssue("");
            render();
          });
          actions.appendChild(picker);
          actions.appendChild(resume);
          row.appendChild(actions);
        }
        var remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "移除";
        remove.setAttribute("aria-label", "移除 " + file.name);
        remove.addEventListener("click", async function () {
          if (remove.disabled || send?.disabled) { return; }
          remove.disabled = true;
          var pending = pendingAgentUploads.get(file);
          var path = file.uploadPath || (pending && pending.path);
          if (path) {
            agentFileRemovals += 1;
            try { await request(path, { method: "DELETE" }); }
            catch (error) { remove.disabled = false; showIssue("暂时无法移除附件，请重试。"); return; }
            finally { agentFileRemovals -= 1; }
          }
          pendingAgentUploads.delete(file);
          var items = agentAttachments[kind];
          var currentIndex = items.indexOf(file);
          if (currentIndex === -1) { return; }
          items.splice(currentIndex, 1);
          showIssue("");
          var buttons = render();
          (buttons[index] || buttons[buttons.length - 1] || input).focus();
        });
        actions.appendChild(remove);
        list.appendChild(row);
        return remove;
      });
    };
    var addSelection = function () {
      var chosen = Array.from(input.files || []);
      input.value = "";
      if (chosen.length === 0 || send?.disabled) { return; }
      var next = agentAttachments[kind].concat(chosen);
      var issue = agentAttachmentIssue(next, images);
      showIssue(issue);
      if (issue) { return; }
      clearAgentAttachmentReuse();
      agentAttachments[kind] = next;
      render();
    };
    input.addEventListener("change", addSelection);
    if (agentAttachments[kind].length > 0) { render(); }
    addSelection();
    return render;
  };
  var prepareAgentUpload = async function (requestPath, attachment) {
    if (attachment.uploadId && attachment.receivedBytes === attachment.size) {
      return { id: attachment.uploadId };
    }
    var file = attachment.source || attachment;
    var pending = pendingAgentUploads.get(file);
    if (!pending) {
      status("正在检查「" + file.name + "」…");
      var chunks = [];
      for (var start = 0; start < file.size; start += UPLOAD_CHUNK_BYTES) {
        var bytes = await file.slice(start, start + UPLOAD_CHUNK_BYTES).arrayBuffer();
        var digest = await crypto.subtle.digest("SHA-256", bytes);
        chunks.push(Array.from(new Uint8Array(digest), function (b) { return b.toString(16).padStart(2, "0"); }).join(""));
      }
      var uploadId = attachment.uploadId || crypto.randomUUID();
      pending = { id: uploadId, path: agentUploadPath(requestPath, uploadId),
        manifest: JSON.stringify({ name: file.name, mime_type: file.type || "", byte_length: file.size, chunks: chunks }) };
      pendingAgentUploads.set(file, pending);
    }
    var progress = await request(pending.path, { method: "POST", body: pending.manifest });
    return { id: pending.id, path: pending.path, attachment: attachment, file: file, progress: progress };
  };
  var uploadPreparedAgentFile = async function (upload) {
    if (!upload.file) { return upload.id; }
    var file = upload.file;
    var attachment = upload.attachment;
    var progress = upload.progress;
    while (progress.received_bytes < file.size) {
      var offset = progress.received_bytes;
      status("正在上传「" + file.name + "」 " + Math.floor(offset * 100 / file.size) + "%");
      progress = await request(upload.path + "?offset=" + offset, {
        method: "PUT", headers: { "content-type": "application/octet-stream" },
        body: file.slice(offset, offset + UPLOAD_CHUNK_BYTES)
      });
    }
    if (attachment.uploadId) { attachment.receivedBytes = progress.received_bytes; }
    return upload.id;
  };
  var sendAgentRequest = async function () {
    var viewVersion = agentNavigationVersion;
    if (composeModelRefresh && await composeModelRefresh === "updated") { return; }
    if (viewVersion !== agentNavigationVersion) { return; }
    if (voiceInputBusy?.()) { status("请先完成录音转写或取消。"); return; }
    if (agentFileRemovals > 0) { status("正在移除附件，请稍候。", true); return; }
    var input = document.getElementById("pi-agent-input");
    var requestId = document.getElementById("pi-agent-request-id");
    var parentRequestId = document.getElementById("pi-agent-parent-request-id");
    var branchFromRequestId = document.getElementById("pi-agent-branch-from-request-id");
    var reuse = document.getElementById("pi-agent-reuse-attachments");
    var handoffInput = document.getElementById("pi-agent-handoff");
    var modelSettings = readAgentModelSettings("compose");
    var modelConfigRevision = meta("pi-model-config-revision");
    var id = requestId === null ? "" : String(requestId.value);
    if (!id) {
      status("请求标识缺失，请刷新页面后重试", true);
      return;
    }
    var requestPath = agentBasePath + "/" + encodeURIComponent(id);
    var parent = parentRequestId?.value || "";
    var branchFrom = branchFromRequestId?.value || "";
    if (uncertainAgentRequestId === id) {
      status("正在确认上次发送…");
      try {
        var previous = await request(requestPath + "?accepted=1");
        if (viewVersion !== agentNavigationVersion) { return; }
        if (previous && previous.accepted === true) {
          await openAcceptedAgentRequest(requestPath + "/page");
          return;
        }
        if (previous && previous.accepted === false) {
          uncertainAgentRequestId = "";
        }
      } catch (error) {
        if (error.message === "unauthenticated" && await recoverComposeModels()) { return; }
      }
      if (uncertainAgentRequestId) {
        status("暂时无法确认是否已受理，请稍后再试。", true);
        return;
      }
    }
    var text = input === null ? "" : String(input.value);
    if (!text.trim()) {
      status("请先输入任务或问题", true);
      return;
    }
    var handoffValue = handoffInput?.value || "";
    if (handoffValue && handoffValue === staleUploadHandoff) {
      status("请重新选择关联项目或选择不关联。", true);
      return;
    }
    var handoff = handoffValue ? JSON.parse(decodeURIComponent(handoffValue)) : undefined;
    var files = agentAttachments.images.slice();
    var attachments = agentAttachments.files.slice();
    if (reuse?.checked && (files.length > 0 || attachments.length > 0)) {
      status("请移除新附件，或取消「沿用原附件」。", true);
      return;
    }
    var attachmentIssue = agentAttachmentIssue(attachments, false);
    if (attachmentIssue) { status(attachmentIssue, true); return; }
    var imageIssue = agentAttachmentIssue(files, true);
    if (imageIssue) { status(imageIssue, true); return; }
    if (files.concat(attachments).some(function (file) { return file.uploadId && file.receivedBytes < file.size && !file.source; })) {
      status("请选择未传完的原文件，或先移除该附件。", true);
      return;
    }
    activeComposeDraft = undefined;
    var uploadIds = [];
    var imageUploadIds = [];
    var resumableImages = files.some(function (file) { return file.uploadId || pendingAgentUploads.has(file); }) ||
      files.reduce(function (sum, file) { return sum + file.size; }, 0) > UPLOAD_CHUNK_BYTES;
    var resumable = resumableImages || attachments.some(function (file) { return file.uploadId || file.size > MAX_AGENT_FILE_BYTES || pendingAgentUploads.has(file); }) ||
      attachments.reduce(function (sum, file) { return sum + file.size; }, 0) > MAX_AGENT_TOTAL_FILE_BYTES;
    if (resumable) {
      try {
        window.history?.replaceState(window.history.state ?? null, "", uploadDraftPrefix + encodeURIComponent(id));
        var draftSettings = modelSettings && (modelConfigRevision
          ? { ...modelSettings, model_config_revision: modelConfigRevision }
          : modelSettings);
        await request(requestPath + "/uploads", {
          method: "POST", body: JSON.stringify({
            input: text, parent_request_id: parent || undefined,
            options: draftSettings || handoff ? { model_settings: draftSettings || undefined, handoff: handoff } : undefined
          })
        });
        var pendingFiles = [];
        var pendingImages = [];
        for (var attachment of attachments) { pendingFiles.push(await prepareAgentUpload(requestPath, attachment)); }
        if (resumableImages) {
          for (var image of files) { pendingImages.push(await prepareAgentUpload(requestPath, image)); }
        }
        for (var pendingFile of pendingFiles) { uploadIds.push(await uploadPreparedAgentFile(pendingFile)); }
        for (var pendingImage of pendingImages) { imageUploadIds.push(await uploadPreparedAgentFile(pendingImage)); }
      } catch (error) {
        if (error.message === "unauthenticated" && await recoverComposeModels()) { return; }
        var messages = {
          capacity_exceeded: "工作台的附件存储已满。",
          request_id_conflict: "附件与已保存的原件不一致，或请求已受理。请重新选择原件，或刷新检查。",
          payload_digest_mismatch: "文件内容发生了变化，请移除后重新添加。",
          invalid_request: "附件格式或名称无法上传，请检查后重新添加。"
        };
        status(messages[error.message] || "附件上传中断。恢复连接后再点「发送」，会接着上传。", true);
        return;
      }
    }
    if (viewVersion !== agentNavigationVersion) { return; }
    status("正在发送…");
    try {
      var body;
      if ((!resumableImages && files.length > 0) || (!resumable && attachments.length > 0)) {
        body = new FormData();
        body.append("request_id", id);
        body.append("input", text);
        if (parent) { body.append("parent_request_id", parent); }
        if (branchFrom) { body.append("branch_from_request_id", branchFrom); }
        if (modelSettings) {
          body.append("model_id", modelSettings.model_id);
          body.append("thinking_level", modelSettings.thinking_level);
          if (modelConfigRevision) body.append("model_config_revision", modelConfigRevision);
        }
        if (handoff !== undefined) {
          body.append("handoff", JSON.stringify(handoff));
        }
        for (var fileIndex = 0; !resumableImages && fileIndex < files.length; fileIndex += 1) {
          body.append("images", files[fileIndex], files[fileIndex].name);
        }
        for (var attachmentIndex = 0; !resumable && attachmentIndex < attachments.length; attachmentIndex += 1) {
          body.append("files", attachments[attachmentIndex], attachments[attachmentIndex].name);
        }
        for (var submittedUploadId of uploadIds) { body.append("upload_ids", submittedUploadId); }
        for (var submittedImageId of imageUploadIds) { body.append("image_upload_ids", submittedImageId); }
      } else {
        body = { request_id: id, input: text };
        if (uploadIds.length > 0) { body.upload_ids = uploadIds; }
        if (imageUploadIds.length > 0) { body.image_upload_ids = imageUploadIds; }
        if (parent) { body.parent_request_id = parent; }
        if (branchFrom) { body.branch_from_request_id = branchFrom; }
        if (reuse?.checked) {
          body.reuse_attachments_from = String(reuse.value);
          window.history?.replaceState(window.history.state ?? null, "", uploadDraftPrefix + encodeURIComponent(id));
        }
        if (modelSettings) {
          body.model_id = modelSettings.model_id;
          body.thinking_level = modelSettings.thinking_level;
          if (modelConfigRevision) body.model_config_revision = modelConfigRevision;
        }
        if (handoff !== undefined) { body.handoff = handoff; }
        body = JSON.stringify(body);
      }
      if (!resumable && !reuse?.checked) {
        window.history?.replaceState(window.history.state ?? null, "", agentAcceptancePrefix + encodeURIComponent(id));
      }
      var response = await request(agentBasePath, {
        method: "POST",
        headers: agentRequestHeaders,
        body: body
      });
      if (viewVersion !== agentNavigationVersion) { return; }
      var result = response && response.request;
      if (result && result.request_id === id) {
        await openAcceptedAgentRequest(requestPath + "/page", response.request_html);
        return;
      }
    } catch (error) {
      if (viewVersion !== agentNavigationVersion) { return; }
      if (error && (error.message === "revision_conflict" || error.message === "unauthenticated")) {
        await recoverComposeModels();
        return;
      }
    }
    uncertainAgentRequestId = id;
    status("暂时无法确认是否已受理。恢复连接后再点「发送」，会先查看原请求。", true);
  };
  var parseMobilePage = function (html, expectedPage) {
    var next = new window.DOMParser().parseFromString(html, "text/html");
    var pageName = next.body.getAttribute("data-page");
    if (!pageName || (expectedPage && pageName !== expectedPage)) {
      throw new Error("request_view_unavailable");
    }
    return next;
  };
  var readMobilePage = async function (href, expectedPage) {
    var response = await fetch(href, { credentials: "same-origin", redirect: "error" });
    if (!response.ok) { throw new Error("request_view_unavailable"); }
    return parseMobilePage(await response.text(), expectedPage);
  };
  var syncMobilePageMeta = function (next, names) {
    names.forEach(function (name) {
      var selector = 'meta[name="' + name + '"]';
      var current = document.querySelector(selector);
      var incoming = next.querySelector(selector);
      if (current && incoming) { current.content = incoming.content; }
      else if (current) { current.remove(); }
      else if (incoming) { document.head.appendChild(incoming); }
    });
    csrf = meta("pi-csrf");
  };
  var agentNavigationVersion = 0;
  var disposeAgentStream;
  var disposeVoiceInput, voiceInputBusy;
  var disposeReplySpeech;
  var currentWorkspaceView = function () {
    var version = agentNavigationVersion;
    var main = document.querySelector("main");
    return function () { return version === agentNavigationVersion && main?.isConnected !== false; };
  };
  var supportsAgentNavigation = typeof window.DOMParser === "function" &&
    typeof window.history?.pushState === "function" && typeof window.history?.replaceState === "function";
  var refreshActionView = async function (message, isError, expectedPage) {
    if (!supportsAgentNavigation) {
      status(message, isError);
      window.location.reload();
      return;
    }
    var updated = await openAgentView(
      window.location.pathname + window.location.search,
      "refresh",
      window.scrollY,
      undefined,
      expectedPage || page
    );
    if (updated === false) {
      offerReload(message + " 当前页面暂时无法更新。");
      return;
    }
    status(message, isError);
  };
  var composeDrafts = new Map();
  var activeComposeDraft;
  var rememberComposeDraft = function () {
    if (!activeComposeDraft) { return; }
    var { key, input, seedText, reuse, seedReuse } = activeComposeDraft;
    var handoff = document.getElementById("pi-agent-handoff")?.value;
    var model = composeModelEdited ? readAgentModelSettings("compose") : null;
    if (input.value === seedText && reuse?.checked === seedReuse && !handoff && !model &&
        agentAttachments.images.length === 0 && agentAttachments.files.length === 0) { return; }
    composeDrafts.set(key, {
      text: input.value,
      reuse: reuse?.checked,
      attachments: agentAttachments,
      options: {
        handoff: handoff ? JSON.parse(decodeURIComponent(handoff)) : undefined,
        model_settings: model ? { ...model, model_config_revision: meta("pi-model-config-revision") } : undefined
      }
    });
    if (composeDrafts.size > 5) { composeDrafts.delete(composeDrafts.keys().next().value); }
  };
  var restoreComposeDraft = function () {
    if (!supportsAgentNavigation) { return; }
    var input = document.getElementById("pi-agent-input");
    var requestId = document.getElementById("pi-agent-request-id");
    if (!input || !requestId) { return; }
    var hash = window.location.hash || "";
    if (hash.startsWith(uploadDraftPrefix) || hash.startsWith(agentAcceptancePrefix)) { return; }
    var state = window.history.state;
    var key = state?.piComposeDraft || requestId.value;
    if (!state?.piComposeDraft) {
      window.history.replaceState({ ...state, piAgentView: "agent", piComposeDraft: key }, "");
    }
    var reuse = document.getElementById("pi-agent-reuse-attachments");
    activeComposeDraft = { key: key, input: input, seedText: input.value, reuse: reuse, seedReuse: reuse?.checked };
    var draft = composeDrafts.get(key);
    if (!draft) { return; }
    composeDrafts.delete(key);
    input.value = draft.text;
    if (reuse && draft.reuse !== undefined) { reuse.checked = draft.reuse; }
    agentAttachments = draft.attachments;
    var feedback = restoreUploadDraftOptions(draft.options);
    if (feedback) { status(feedback); }
  };
  var agentRequestHeaders = supportsAgentNavigation
    ? { ${JSON.stringify(MOBILE_VIEW_HEADER)}: ${JSON.stringify(MOBILE_AGENT_REQUEST_VIEW_VALUE)} }
    : undefined;
  var openAgentView = async function (href, mode, restoredScroll, html, expectedPage) {
    var version = ++agentNavigationVersion;
    if (supportsAgentNavigation) {
      document.body.setAttribute("data-mobile-navigating", "");
      try {
        var next = typeof html === "string" ? parseMobilePage(html, expectedPage) : await readMobilePage(href, expectedPage);
        if (version !== agentNavigationVersion) { return; }
        var currentMain = document.querySelector("main");
        var nextMain = next.querySelector("main");
        if (!currentMain || !nextMain) {
          throw new Error("request_view_unavailable");
        }
        page = next.body.getAttribute("data-page");
        if (mode !== "replace") { rememberComposeDraft(); }
        activeComposeDraft = undefined;
        if (mode === "push") {
          var currentPath = window.location.pathname + window.location.search;
          window.history.replaceState({ ...window.history.state,
            piAgentView: document.body.getAttribute("data-page"), scroll: window.scrollY,
            recentOpen: currentMain.querySelector(".mobile-home-recent")?.open
          }, "");
          window.history.pushState({ piAgentView: page, from: currentPath, scroll: 0 }, "", href);
        } else if (mode === "replace") {
          var state = { ...window.history.state, piAgentView: page, scroll: 0 };
          delete state.piComposeDraft;
          window.history.replaceState(state, "", href);
        }
        if (disposeAgentStream) { disposeAgentStream(); disposeAgentStream = undefined; }
        if (disposeVoiceInput) { disposeVoiceInput(); }
        if (disposeReplySpeech) { disposeReplySpeech(); }
        if (disposeUploadDraftRestoration) { disposeUploadDraftRestoration(); disposeUploadDraftRestoration = undefined; }
        agentAttachments = { images: [], files: [] };
        staleUploadHandoff = "";
        composeModelEdited = false;
        syncMobilePageMeta(next, ["pi-csrf", "pi-model-config-revision", ...planMetaNames]);
        setPlanView();
        document.body.setAttribute("data-page", page);
        if (mode !== "refresh" || page !== "ledger") { nextMain.classList.add("mobile-view-updated"); }
        var recent = nextMain.querySelector(".mobile-home-recent");
        if (mode === "history" && recent && window.history.state?.recentOpen) { recent.open = true; }
        var focusHeading = mode !== "history" && mode !== "refresh";
        if (mode === "refresh" && page === "ledger") {
          focusHeading = currentMain.contains(document.activeElement);
        }
        currentMain.replaceWith(nextMain);
        document.title = next.title;
        agentResultShown = false;
        window.scrollTo(0, restoredScroll || 0);
        var heading = nextMain.querySelector("h1");
        if (heading && focusHeading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
        wireWorkspaceView(nextMain);
        return true;
      } catch (error) { /* Fall back to the corresponding browser navigation. */ }
      finally {
        if (version === agentNavigationVersion) { document.body.removeAttribute("data-mobile-navigating"); }
      }
    }
    if (version !== agentNavigationVersion) { return; }
    if (supportsAgentNavigation && mode === "refresh" && expectedPage === "ledger") { return false; }
    if (mode === "history") { window.location.reload(); }
    else { window.location.assign(href); }
  };
  var openAcceptedAgentRequest = function (href, html) {
    status("Pi 已收到，正在连接答复…");
    return openAgentView(href, "replace", 0, html);
  };
  var restoreAgentAcceptance = async function () {
    var send = document.getElementById("pi-agent-send");
    var requestId = document.getElementById("pi-agent-request-id");
    if (!send || !requestId) { return; }
    var marker = window.location.hash || "";
    if (!marker.startsWith(agentAcceptancePrefix)) { return; }

    var clearMarker = function () {
      window.history.replaceState(window.history.state ?? null, "", window.location.pathname + window.location.search);
    };
    var id;
    try { id = decodeURIComponent(marker.slice(agentAcceptancePrefix.length)); }
    catch (error) { clearMarker(); return; }
    if (!id) { clearMarker(); return; }

    var stillHere = currentWorkspaceView();
    var requestPath = agentBasePath + "/" + encodeURIComponent(id);
    send.disabled = true;
    status("正在确认上次发送…");
    try {
      var previous;
      try { previous = await request(requestPath + "?accepted=1"); }
      catch (error) {
        if (error.message !== "unauthenticated") { throw error; }
        await restoreDeviceSession();
        previous = await request(requestPath + "?accepted=1");
      }
      if (!stillHere()) { return; }
      if (previous?.accepted === true) {
        if (supportsAgentNavigation) { await openAcceptedAgentRequest(requestPath + "/page"); }
        else { window.location.replace(requestPath + "/page"); }
        return;
      }
      if (previous?.accepted !== false) { throw new Error("request_status_unavailable"); }
      requestId.value = id;
      status("还未查到上次请求。请核对输入和附件后再发送。");
    } catch (error) {
      if (!stillHere()) { return; }
      if (["404", "403", "actor_mismatch", "forbidden"].includes(error.message)) {
        clearMarker();
        status("无法打开上次请求，可以继续发起新请求。", true);
      } else {
        requestId.value = id;
        uncertainAgentRequestId = id;
        status("暂时无法确认上次发送。恢复连接后再点「发送」，会先查询原请求。", true);
      }
    } finally {
      if (stillHere()) { send.disabled = false; }
    }
  };
  var wireAgentNavigation = function () {
    if (!supportsAgentNavigation) { return; }
    window.addEventListener("pagehide", function () { composeDrafts.clear(); });
    window.addEventListener("popstate", function (event) {
      var destination = event.state?.piAgentView;
      if (!destination) { return; }
      void openAgentView(window.location.pathname + window.location.search, "history", event.state.scroll, undefined, destination === true ? "agent" : destination);
    });
    document.addEventListener("click", function (event) {
      var link = event.target?.closest?.("a[data-agent-navigation]");
      if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
          event.shiftKey || event.altKey || link.origin !== window.location.origin || link.hasAttribute("download") ||
          (link.target && link.target !== "_self")) { return; }
      event.preventDefault();
      if (link.getAttribute("aria-busy") === "true") { return; }
      var href = link.pathname + link.search;
      link.setAttribute("aria-busy", "true");
      var navigation = link.getAttribute("data-agent-navigation");
      if (navigation === "return" && window.history.state?.from === href) {
        link.removeAttribute("aria-busy");
        window.history.back();
        return;
      }
      var mode = navigation === "page" ? "replace" : navigation === "refresh" ? "refresh" : "push";
      void openAgentView(href, mode, mode === "refresh" ? window.scrollY : 0, undefined, link.getAttribute("data-workbench-page"))
        .finally(function () { link.removeAttribute("aria-busy"); });
    });
    document.addEventListener("submit", function (event) {
      var form = event.target;
      if (event.defaultPrevented || !form?.matches?.("form[data-agent-preview-jump]")) { return; }
      var url = new URL(form.action);
      if (url.origin !== window.location.origin) { return; }
      event.preventDefault();
      var button = form.querySelector('button[type="submit"]');
      url.search = new URLSearchParams(new FormData(form)).toString();
      void runWithProgress(button, "正在跳转…", function () {
        return openAgentView(url.pathname + url.search, "replace");
      });
    });
  };
  var activeAgentRequestId = function () {
    var input = document.getElementById("pi-agent-active-request-id");
    return input === null ? "" : String(input.value);
  };
  var AGENT_THINKING_LABELS = {
    off: "关闭",
    minimal: "极简",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "极高",
    max: "最高"
  };
  var DELEGATION_PROGRESS_PHASES = ${JSON.stringify(DELEGATION_PROGRESS_PHASES)};
  var DELEGATION_PROGRESS_LABELS = ${JSON.stringify(DELEGATION_PROGRESS_LABELS)};
  var delegationCards = new WeakSet();
  var setDelegationOptions = function (select, options) {
    select.replaceChildren(...options.map(function (option) {
      var item = document.createElement("option");
      item.value = option.id;
      item.textContent = option.label;
      return item;
    }));
  };
  var wireDelegationCards = function (root) {
    var cards = root.matches?.("[data-delegation-card]") ? [root] : nodeArray(root.querySelectorAll("[data-delegation-card]"));
    cards.forEach(function (card) {
      if (delegationCards.has(card)) { return; }
      delegationCards.add(card);
      var id = card.dataset.delegationCard;
      var endpoint = card.dataset.delegationEndpoint;
      var state = card.dataset.delegationState;
      var statusLine = card.querySelector("[data-delegation-status]");
      var progressLine = card.querySelector("[data-delegation-progress]");
      var progressSteps = nodeArray(card.querySelectorAll("[data-delegation-progress-step]"));
      var form = card.querySelector("form");
      var checking = false;
      var setProgress = function (progress) {
        var phase = progress?.phase || "";
        var current = DELEGATION_PROGRESS_PHASES.indexOf(phase);
        if (progressLine !== null) {
          var label = DELEGATION_PROGRESS_LABELS[phase] || "";
          if (progressLine.textContent !== label) { progressLine.textContent = label; }
          progressLine.hidden = !label;
        }
        progressSteps.forEach(function (step, index) {
          var stepState = current < 0 ? "pending" : index < current ? "completed" : index === current ? "current" : "pending";
          step.dataset.stepState = stepState;
          if (stepState === "current") { step.setAttribute("aria-current", "step"); }
          else { step.removeAttribute("aria-current"); }
        });
      };
      var update = async function (operation, selection) {
        var isCheck = operation === "reconcile";
        if (!card.isConnected || (isCheck && checking)) { return; }
        if (isCheck) { checking = true; }
        try {
          var payload = await request(endpoint + "/" + operation, {
            method: "POST", body: JSON.stringify(selection ? { id: id, selection: selection } : { id: id })
          });
          var current = payload.delegations.find(function (item) { return item.id === id; });
          if (card.isConnected && current && current.state !== state) {
            var template = document.createElement("template");
            template.innerHTML = payload.delegation_html;
            var next = nodeArray(template.content.querySelectorAll("[data-delegation-card]")).find(function (item) {
              return item.dataset.delegationCard === id;
            });
            if (next) { card.replaceWith(next); wireDelegationCards(next); }
          } else if (card.isConnected && current?.can_check_start && isCheck) {
            statusLine.textContent = "尚未找到本次执行记录";
          } else if (card.isConnected && current && state === "running") {
            statusLine.textContent = "执行中";
            setProgress(current.progress);
          }
        } finally { if (isCheck) { checking = false; } }
      };
      if (form?.matches("[data-delegation-confirm]")) {
        var options = JSON.parse(form.dataset.options);
        var executor = form.elements.namedItem("executor");
        var model = form.elements.namedItem("model");
        var effort = form.elements.namedItem("effort");
        var session = form.elements.namedItem("session");
        var currentOptions = function () { return options.find(function (item) { return item.executor === executor.value; }); };
        var updateEffort = function () {
          var chosen = currentOptions().models.find(function (item) { return item.id === model.value; });
          setDelegationOptions(effort, chosen.efforts.map(function (item) { return { id: item, label: AGENT_THINKING_LABELS[item] || item }; }));
        };
        var updateExecutor = function () {
          var current = currentOptions();
          setDelegationOptions(model, current.models.map(function (item) { return { id: item.id, label: item.id }; }));
          var recommendedModel = current.models.find(function (item) { return item.id === form.dataset.recommendedModel; });
          if (recommendedModel) model.value = recommendedModel.id;
          var recommended = current.sessions.find(function (item) { return item.id === form.dataset.recommendedSession; });
          setDelegationOptions(session, [{ id: "", label: "新建会话" }].concat(current.sessions.map(function (item) {
            return item === recommended ? { id: item.id, label: "推荐续用 · " + item.label } : item;
          })));
          if (recommended) session.value = recommended.id;
          updateEffort();
          if (recommendedModel && recommendedModel.efforts.includes(form.dataset.recommendedEffort)) {
            effort.value = form.dataset.recommendedEffort;
          }
        };
        executor.addEventListener("change", updateExecutor);
        model.addEventListener("change", updateEffort);
        updateExecutor();
        form.addEventListener("submit", function (event) {
          event.preventDefault();
          var selection = {
            executor: executor.value, model: model.value, effort: effort.value,
            session: session.value ? { mode: "resume", delegation_id: session.value } : { mode: "new" }
          };
          statusLine.textContent = "正在提交确认…";
          void runWithProgress(form.querySelector("button"), "正在派发…", function () { return update("start", selection); })
            .catch(function (error) {
              statusLine.textContent = error?.message === "run_already_active"
                ? "这个会话还有任务未结束。等它结束后重试，或选择新建会话。"
                : "确认未完成，选择保留，可再次确认。";
            });
        });
      }
      if (form?.matches("[data-delegation-refresh]")) {
        var check = function () { return update("reconcile").catch(function () { statusLine.textContent = "暂时无法获取执行状态"; }); };
        var poll = async function () {
          if (!card.isConnected) { return; }
          if (!document.hidden) { await check(); }
          if (card.isConnected) { window.setTimeout(poll, document.hidden ? 8000 : 3000); }
        };
        if (state === "running" || state === "cancel_requested") { window.setTimeout(poll, 1200); }
        form?.addEventListener("submit", function (event) {
          event.preventDefault();
          var button = event.submitter || form.querySelector("button");
          if (button.value === "cancel") {
            void runWithProgress(button, "正在请求停止…", function () { return update("cancel"); })
              .catch(function () { statusLine.textContent = "停止请求尚未确认，可查看进度。"; });
            return;
          }
          void runWithProgress(button, "查询中…", check);
        });
      }
      var steerForm = card.querySelector("[data-delegation-steer]");
      if (steerForm && state === "running") {
        var pendingSteer;
        steerForm.addEventListener("submit", function (event) {
          event.preventDefault();
          var textarea = steerForm.elements.namedItem("steer_text");
          var text = String(textarea.value || "").trim();
          if (!text) return;
          var button = event.submitter || steerForm.querySelector("button");
          if (!pendingSteer || pendingSteer.text !== text) {
            pendingSteer = { id: crypto.randomUUID(), text: text };
          }
          void runWithProgress(button, "正在补充…", async function () {
            await request(endpoint + "/steer", {
              method: "POST",
              body: JSON.stringify({ id: id, text: text, steer_id: pendingSteer.id })
            });
            pendingSteer = undefined;
            textarea.value = "";
            statusLine.textContent = "补充要求已交给执行 Agent";
          }).catch(function () {
            statusLine.textContent = "补充尚未确认，请查看执行进度";
          });
        });
      }
    });
  };
  var nodeArray = function (nodes) {
    var values = [];
    if (nodes === null || nodes === undefined) { return values; }
    for (var index = 0; index < nodes.length; index += 1) {
      values.push(nodes[index]);
    }
    return values;
  };
  var agentSettingsElements = function (prefix) {
    return {
      models: nodeArray(document.querySelectorAll('[data-agent-model-option="' + prefix + '"]')),
      thinking: nodeArray(document.querySelectorAll('[data-agent-thinking-input="' + prefix + '"]')),
      summary: document.getElementById("pi-agent-" + prefix + "-settings-summary"),
      status: document.getElementById("pi-agent-" + prefix + "-settings-status")
    };
  };
  var selectedAgentModel = function (elements) {
    for (var index = 0; index < elements.models.length; index += 1) {
      if (elements.models[index].checked) { return elements.models[index]; }
    }
    return elements.models[0] || null;
  };
  var selectedAgentThinking = function (elements) {
    for (var index = 0; index < elements.thinking.length; index += 1) {
      if (elements.thinking[index].checked && !elements.thinking[index].disabled) {
        return elements.thinking[index];
      }
    }
    return null;
  };
  var syncAgentThinkingOptions = function (prefix) {
    var elements = agentSettingsElements(prefix);
    var model = selectedAgentModel(elements);
    if (model === null || elements.thinking.length === 0) { return; }
    var levels = String(model.getAttribute("data-thinking-levels") || "")
      .split(",").filter(function (level) { return Boolean(level); });
    var fallback = String(model.getAttribute("data-default-thinking-level") || levels[0] || "off");
    var currentInput = selectedAgentThinking(elements);
    var current = currentInput === null ? "" : String(currentInput.value || "");
    var wanted = levels.indexOf(current) >= 0 ? current : fallback;
    for (var index = 0; index < elements.thinking.length; index += 1) {
      var input = elements.thinking[index];
      var supported = levels.indexOf(String(input.value)) >= 0;
      input.disabled = !supported;
      input.checked = supported && String(input.value) === wanted;
      var option = input.parentElement || input.parentNode;
      if (option) { option.hidden = !supported; }
    }
  };
  var readAgentModelSettings = function (prefix) {
    var elements = agentSettingsElements(prefix);
    var model = selectedAgentModel(elements);
    var thinking = selectedAgentThinking(elements);
    if (model === null || thinking === null || !model.value || !thinking.value) { return null; }
    return {
      model_id: String(model.value),
      thinking_level: String(thinking.value)
    };
  };
  var updateAgentSettingsSummary = function (prefix, settings) {
    var elements = agentSettingsElements(prefix);
    if (elements.summary !== null) {
      var model = elements.models.find(function (option) {
        return String(option.value) === settings.model_id;
      });
      var modelLabel = elements.summary.querySelector("[data-agent-settings-model]");
      var thinkingLabel = elements.summary.querySelector("[data-agent-settings-thinking]");
      var name = model && model.getAttribute("data-agent-label");
      if (modelLabel !== null && name) { modelLabel.textContent = name; }
      if (thinkingLabel !== null) {
        thinkingLabel.textContent = AGENT_THINKING_LABELS[settings.thinking_level] || settings.thinking_level;
      }
    }
  };
  var composeModelEdited = false;
  var activeModelEdited = false;
  var pendingActiveModelSettings;
  var sameAgentModelSettings = function (left, right) {
    return left && right && left.model_id === right.model_id && left.thinking_level === right.thinking_level;
  };
  var showActiveModelSettings = function (settings) {
    if (!settings) { return; }
    updateAgentSettingsSummary("active", settings);
    var elements = agentSettingsElements("active");
    if (sameAgentModelSettings(pendingActiveModelSettings, settings)) {
      pendingActiveModelSettings = undefined;
      if (elements.status !== null) { elements.status.textContent = "已更新。后续模型推理使用新设置。"; }
    }
    if (activeModelEdited) {
      if (!sameAgentModelSettings(readAgentModelSettings("active"), settings)) { return; }
      activeModelEdited = false;
    }
    if (!elements.models.some(function (option) { return option.value === settings.model_id; })) { return; }
    elements.models.forEach(function (option) { option.checked = option.value === settings.model_id; });
    syncAgentThinkingOptions("active");
    var thinking = elements.thinking.find(function (option) { return !option.disabled && option.value === settings.thinking_level; });
    if (thinking) { elements.thinking.forEach(function (option) { option.checked = option === thinking; }); }
  };
  var wireAgentModelSettings = function (prefix) {
    var elements = agentSettingsElements(prefix);
    if (elements.models.length === 0) { return; }
    for (var modelIndex = 0; modelIndex < elements.models.length; modelIndex += 1) {
      elements.models[modelIndex].addEventListener("change", function () {
        syncAgentThinkingOptions(prefix);
        var settings = readAgentModelSettings(prefix);
        if (prefix === "compose" && settings !== null) {
          composeModelEdited = true;
          updateAgentSettingsSummary(prefix, settings);
        }
        if (prefix === "active") { activeModelEdited = true; }
      });
    }
    for (var thinkingIndex = 0; thinkingIndex < elements.thinking.length; thinkingIndex += 1) {
      elements.thinking[thinkingIndex].addEventListener("change", function () {
        var settings = readAgentModelSettings(prefix);
        if (prefix === "compose" && settings !== null) {
          composeModelEdited = true;
          updateAgentSettingsSummary(prefix, settings);
        }
        if (prefix === "active") { activeModelEdited = true; }
      });
    }
    syncAgentThinkingOptions(prefix);
  };
  var applyComposeModelSettings = function (settings) {
    var elements = agentSettingsElements("compose");
    var model = settings && elements.models.find(function (option) { return option.value === settings.model_id; });
    if (!model) { return false; }
    elements.models.forEach(function (option) { option.checked = option === model; });
    syncAgentThinkingOptions("compose");
    var thinking = elements.thinking.find(function (option) {
      return !option.disabled && option.value === settings.thinking_level;
    });
    if (thinking) { elements.thinking.forEach(function (option) { option.checked = option === thinking; }); }
    updateAgentSettingsSummary("compose", readAgentModelSettings("compose") || settings);
    return true;
  };
  var composeModelRefresh;
  var refreshComposeModels = function () {
    if (composeModelRefresh) { return composeModelRefresh; }
    composeModelRefresh = (async function () {
      var version = agentNavigationVersion;
      var revision = document.querySelector('meta[name="pi-model-config-revision"]');
      var picker = document.querySelector('[data-agent-settings="compose"]');
      if (revision === null || picker === null) { return "unavailable"; }
      var snapshot;
      var restored = false;
      try {
        snapshot = await request("/mobile/agent/models");
      } catch (error) {
        if (error.message !== "unauthenticated") { return "unavailable"; }
        try {
          await restoreDeviceSession();
          snapshot = await request("/mobile/agent/models");
          restored = true;
        } catch (error) { return "unavailable"; }
      }
      if (snapshot === null || version !== agentNavigationVersion) { return "unavailable"; }
      csrf = snapshot.csrf_token;
      var template = document.createElement("template");
      template.innerHTML = snapshot.settings_html;
      var nextPicker = template.content.firstElementChild;
      if (nextPicker === null) { return "unavailable"; }
      if (revision.getAttribute("content") === snapshot.config_revision) {
        var currentQuota = picker.querySelector("[data-agent-quota-slot]");
        var nextQuota = nextPicker.querySelector("[data-agent-quota-slot]");
        if (currentQuota && nextQuota && !currentQuota.isEqualNode(nextQuota)) { currentQuota.replaceWith(nextQuota); }
        return restored ? "restored" : "current";
      }
      var keepSelection = composeModelEdited || document.querySelector("[data-agent-inherited-model]") !== null;
      var previous = keepSelection ? readAgentModelSettings("compose") : null;
      nextPicker.open = true;
      picker.replaceWith(nextPicker);
      revision.setAttribute("content", snapshot.config_revision);
      wireAgentModelSettings("compose");
      applyComposeModelSettings(previous);
      status("模型配置已更新。请核对后再发送。");
      return "updated";
    })().finally(function () { composeModelRefresh = undefined; });
    return composeModelRefresh;
  };
  var recoverComposeModels = async function () {
    var outcome = await refreshComposeModels();
    if (outcome === "updated") { return true; }
    if (outcome === "restored") {
      status("已重新连接。请再点一次发送。");
      return true;
    }
    status("暂时无法更新模型配置。请检查连接后再试。", true);
    return false;
  };
  var composeVisibilityWired = false;
  var watchComposeModels = function () {
    if (composeVisibilityWired) { return; }
    if (document.querySelector('[data-agent-settings="compose"]') === null) { return; }
    composeVisibilityWired = true;
    var refreshWhenVisible = function () {
      var send = document.getElementById("pi-agent-send");
      if (document.visibilityState === "visible" && send && !send.disabled) { void refreshComposeModels(); }
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("pageshow", function (event) {
      if (event.persisted) { refreshWhenVisible(); }
    });
  };
  var applyAgentModelSettings = async function () {
    var settings = readAgentModelSettings("active");
    var modelConfigRevision = meta("pi-model-config-revision");
    var id = activeAgentRequestId();
    var elements = agentSettingsElements("active");
    if (!id || !settings) {
      if (elements.status !== null) {
        elements.status.textContent = "当前会话的模型设置不可用，请刷新页面。";
      }
      return;
    }
    if (elements.status !== null) {
      elements.status.textContent = "正在应用…";
    }
    pendingActiveModelSettings = settings;
    var path = "/mobile/agent/" + encodeURIComponent(id);
    var response;
    try {
      response = await request(path + "/settings", {
        method: "POST",
        body: JSON.stringify(modelConfigRevision
          ? { ...settings, model_config_revision: modelConfigRevision }
          : settings)
      });
    } catch (error) {
      var knownFailure = {
        revision_conflict: "模型配置已更新，请刷新后重新选择。",
        precondition_failed: "本次处理已经结束，请刷新查看结果。"
      }[error.message];
      if (knownFailure) {
        pendingActiveModelSettings = undefined;
        if (elements.status !== null) { elements.status.textContent = knownFailure; }
        return;
      }
    }
    if (pendingActiveModelSettings !== settings) { return; }
    if (!response?.request?.model_settings) {
      try {
        try {
          response = await request(path);
        } catch (error) {
          if (error.message !== "unauthenticated") { throw error; }
          await restoreDeviceSession();
          response = await request(path);
        }
      } catch (error) { /* Keep the current selection for the next attempt. */ }
    }
    if (pendingActiveModelSettings !== settings) { return; }
    var current = response?.request?.model_settings;
    showActiveModelSettings(current);
    if (pendingActiveModelSettings === settings && elements.status !== null) {
      elements.status.textContent = current
        ? "已核对当前设置，所选设置尚未生效。"
        : "暂时无法核对当前设置。重新联网后可查看原请求。";
    }
  };
  var TOOL_STAGE_LABELS = {
    conversation: "正在查阅群聊",
    documents: "正在查阅飞书文档",
    workbench: "正在查看工作台",
    history: "正在查看过去的对话",
    review: "正在核对资料",
    drafting: "正在准备内容",
    workspace: "正在查看工作区",
    other: "正在处理请求",
    composing: "正在整理答复"
  };
  var TOOL_STAGE_HISTORY_LABELS = {
    conversation: "群聊",
    documents: "飞书文档",
    workbench: "工作台",
    history: "过去的对话",
    review: "资料",
    drafting: "内容准备",
    workspace: "工作区",
    other: "其他步骤"
  };
  var extendMarkdownParagraph = function (current, next) {
    if (current.nodeName !== "P" || next.nodeName !== "P" || current.hasAttributes() || next.hasAttributes() ||
        current.childNodes.length !== next.childNodes.length) { return false; }
    var text = current.lastChild;
    var incoming = next.lastChild;
    if (text?.nodeType !== 3 || incoming?.nodeType !== 3 || !incoming.data.startsWith(text.data)) { return false; }
    for (var before = text.previousSibling, after = incoming.previousSibling;
      before !== null; before = before.previousSibling, after = after.previousSibling) {
      if (!before.isEqualNode(after)) { return false; }
    }
    text.appendData(incoming.data.slice(text.length));
    return true;
  };
  var agentResultShown = false;
  var openAgentResultPage = function () {
    if (agentResultShown) { return; }
    agentResultShown = true;
    if (!supportsAgentNavigation) { window.location.replace(window.location.pathname); return; }
    var refresh = document.getElementById("pi-agent-refresh");
    if (refresh !== null) { refresh.hidden = false; }
    if (!document.body.hasAttribute("data-mobile-navigating")) {
      void openAgentView(window.location.pathname, "refresh", window.scrollY);
    }
  };
  var watchAgentRequest = function () {
    var id = activeAgentRequestId();
    var panel = document.getElementById("pi-agent-live-response");
    var title = document.getElementById("pi-agent-live-title");
    var liveStatus = document.getElementById("pi-agent-live-status");
    var liveHistory = document.getElementById("pi-agent-live-history");
    var liveQueue = document.getElementById("pi-agent-live-queue");
    var clearQueueButton = document.getElementById("pi-agent-clear-queue");
    var output = document.getElementById("pi-agent-live-text");
    var latestButton = document.getElementById("pi-agent-live-latest");
    var refreshLink = document.getElementById("pi-agent-refresh");
    if (!id || panel === null || title === null || liveStatus === null || output === null) { return; }
    if (typeof window.EventSource !== "function") {
      liveStatus.textContent = "可点「刷新状态」查看最新答复";
      if (refreshLink !== null) { refreshLink.hidden = false; }
      return;
    }
    var source = null;
    var attemptedSessionRecovery = false;
    var lastSequence = -1;
    var finished = false;
    var currentActivity = "";
    var currentCompletedActivities = [];
    var noProgressTimer = 0;
    var showingNoProgress = false;
    var confirmationPanel = function (action, fields) {
      var prefix = "pi-" + action;
      var decisionPanel = document.getElementById(prefix);
      var approveButton = document.getElementById(prefix + "-approve");
      var skipButton = document.getElementById(prefix + "-skip");
      var confirmationId = "";
      var setBusy = function (busy) {
        approveButton.disabled = busy;
        skipButton.disabled = busy;
      };
      var decide = async function (approve) {
        if (!confirmationId) { return; }
        var sentId = confirmationId;
        setBusy(true);
        try {
          await request(agentBasePath + "/" + encodeURIComponent(id) + "/" + action + "/decision", {
            method: "POST",
            body: JSON.stringify({ confirmation_id: sentId, approve: approve })
          });
        } catch (error) {
          if (confirmationId !== sentId) { return; }
          setBusy(false);
          status("未能提交决定，请刷新状态后重试。", true);
        }
      };
      if (approveButton !== null && skipButton !== null) {
        approveButton.addEventListener("click", function () { void decide(true); });
        skipButton.addEventListener("click", function () { void decide(false); });
      }
      return {
        waiting: function () { return Boolean(confirmationId); },
        show: function (preview) {
          if (decisionPanel === null || approveButton === null || skipButton === null) { return; }
          var nextId = preview && typeof preview.confirmation_id === "string" ? preview.confirmation_id : "";
          if (nextId === confirmationId) { return; }
          confirmationId = nextId;
          decisionPanel.hidden = !confirmationId;
          setBusy(false);
          for (var suffix in fields) {
            var element = document.getElementById(prefix + "-" + suffix);
            if (element !== null) { element.textContent = confirmationId ? preview[fields[suffix]] : ""; }
          }
          if (confirmationId) { clearNoProgressTimer(); }
        }
      };
    };
    var publicQuery = confirmationPanel("public-query", { endpoint: "endpoint", tool: "tool", arguments: "arguments_json" });
    var attachmentSave = confirmationPanel("attachment-save", { name: "name", destination: "destination" });
    var clearNoProgressTimer = function () {
      if (noProgressTimer !== 0) {
        window.clearTimeout(noProgressTimer);
        noProgressTimer = 0;
      }
    };
    var scheduleNoProgress = function (progressAgeMs, state) {
      clearNoProgressTimer();
      if (publicQuery.waiting() || attachmentSave.waiting() ||
          (state !== "accepted" && state !== "queued" && state !== "running")) {
        return;
      }
      var age = Number.isFinite(progressAgeMs) && progressAgeMs > 0
        ? progressAgeMs
        : 0;
      var remaining = Math.max(0, AGENT_NO_PROGRESS_AFTER_MS - age);
      noProgressTimer = window.setTimeout(function () {
        noProgressTimer = 0;
        if (!finished && source !== null && source.readyState !== 2) {
          showingNoProgress = true;
          liveStatus.textContent =
            "较久没有新进展，仍在处理；你可以继续等待、发送引导或停止。";
        }
      }, remaining);
    };
    var setActivity = function (
      activity,
      text,
      state,
      retry,
      completedActivities,
      progressAgeMs
    ) {
      showingNoProgress = false;
      currentActivity = typeof activity === "string" ? activity : "";
      currentCompletedActivities = Array.isArray(completedActivities)
        ? completedActivities.slice()
        : [];
      var label;
      if (retry) {
        label = "连接暂时中断，正在自动恢复";
        if (Number.isInteger(retry.attempt) && retry.attempt > 0) {
          label += Number.isInteger(retry.max_attempts) &&
            retry.max_attempts >= retry.attempt
            ? "（第 " + retry.attempt + "/" + retry.max_attempts + " 次）"
            : "（第 " + retry.attempt + " 次）";
        }
        if (Number.isFinite(retry.delay_ms) && retry.delay_ms > 0) {
          label += "，约 " + Math.max(1, Math.ceil(retry.delay_ms / 1000)) + " 秒后继续";
        }
      } else {
        label = TOOL_STAGE_LABELS[currentActivity] ||
          (text ? "正在整理答复" :
            state === "accepted" || state === "queued"
              ? "正在等待处理" : "正在理解请求");
      }
      if (liveStatus.textContent !== label) { liveStatus.textContent = label; }
      if (liveHistory !== null) {
        var history = [];
        if (currentCompletedActivities.length > 0) {
          currentCompletedActivities.forEach(function (stage) {
            var stageLabel = TOOL_STAGE_HISTORY_LABELS[stage];
            if (stageLabel && history.indexOf(stageLabel) < 0) {
              history.push(stageLabel);
            }
          });
        }
        liveHistory.textContent = history.length === 0
          ? ""
          : "此前查看：" + history.join("、");
        liveHistory.hidden = history.length === 0;
      }
      scheduleNoProgress(progressAgeMs, state);
    };
    var setInputQueue = function (queue) {
      if (liveQueue === null) { return; }
      var steering = queue && Number.isInteger(queue.steering) ? queue.steering : 0;
      var followUp = queue && Number.isInteger(queue.follow_up) ? queue.follow_up : 0;
      var parts = [];
      if (steering > 0) { parts.push(steering + " 条引导"); }
      if (followUp > 0) { parts.push(followUp + " 条后续说明"); }
      liveQueue.textContent = parts.length === 0
        ? ""
        : parts.join("、") + "正在排队，当前步骤完成后再接入。";
      liveQueue.hidden = parts.length === 0;
      if (clearQueueButton !== null) {
        clearQueueButton.hidden = parts.length === 0;
      }
    };
    var pendingDelta = "";
    var pendingHtml = "";
    var streamedHtml = "";
    var streamTail = null;
    var scheduledFrame = 0;
    var streamGeneration = 0;
    var followLatest = true;
    var waitingForLatest = false;
    var flushDelta;
    var showLatestButton = function () {
      if (latestButton !== null) {
        latestButton.hidden = !waitingForLatest;
      }
    };
    var scrollToLatest = function () {
      var overflow = output.getBoundingClientRect().bottom - window.innerHeight + 24;
      if (overflow > 0) {
        window.scrollBy(0, overflow);
      }
    };
    var revealLatest = function () {
      if (followLatest) {
        waitingForLatest = false;
        showLatestButton();
        scrollToLatest();
      } else {
        waitingForLatest = true;
        showLatestButton();
      }
    };
    var syncFollowLatest = function () {
      followLatest = output.getBoundingClientRect().bottom <= window.innerHeight + 80;
      if (followLatest) {
        waitingForLatest = false;
        showLatestButton();
      }
    };
    if (latestButton !== null) {
      latestButton.addEventListener("click", function () {
        followLatest = true;
        waitingForLatest = false;
        showLatestButton();
        scrollToLatest();
      });
    }
    window.addEventListener("scroll", syncFollowLatest, { passive: true });
    var clearPendingDelta = function () {
      pendingDelta = "";
      pendingHtml = "";
      streamGeneration += 1;
    };
    var scheduleFlush = function () {
      if (!pendingDelta && !pendingHtml) { return; }
      if (typeof window.requestAnimationFrame !== "function") {
        flushDelta(streamGeneration);
        return;
      }
      if (scheduledFrame !== 0) { return; }
      var generation = streamGeneration;
      scheduledFrame = window.requestAnimationFrame(function () {
        flushDelta(generation);
      });
    };
    var clearStreamTail = function () {
      if (streamTail === null) { return false; }
      streamTail.remove();
      streamTail = null;
      return true;
    };
    var showMarkdown = function (html) {
      var removedTail = clearStreamTail();
      if (streamedHtml === html) { return removedTail; }
      if (!streamedHtml) {
        output.classList.add("has-markdown");
        output.innerHTML = html;
      } else {
        // Compare blocks from the same server renderer. Keeping equal nodes
        // preserves selection and scroll position in completed code and tables.
        var template = document.createElement("template");
        template.innerHTML = html;
        var current = output.firstChild;
        while (current !== null) {
          var following = current.nextSibling;
          var next = template.content.firstChild;
          if (next === null) {
            output.removeChild(current);
          } else if (current.isEqualNode(next) || extendMarkdownParagraph(current, next)) {
            template.content.removeChild(next);
          } else {
            output.replaceChild(next, current);
          }
          current = following;
        }
        if (template.content.firstChild !== null) {
          output.appendChild(template.content);
        }
      }
      streamedHtml = html;
      return true;
    };
    flushDelta = function (generation, follow) {
      scheduledFrame = 0;
      if (generation !== streamGeneration) {
        scheduleFlush();
        return;
      }
      var changed = pendingHtml ? showMarkdown(pendingHtml) : false;
      if (pendingDelta) {
        changed = true;
        if (!streamedHtml) {
          output.textContent = String(output.textContent || "") + pendingDelta;
        } else {
          if (streamTail === null) {
            streamTail = document.createElement("span");
            streamTail.className = "mobile-agent-stream-tail";
            var lastBlock = output.lastElementChild;
            var inlineTail = lastBlock?.matches("p,h1,h2,h3,h4,h5,h6");
            var codeTail = lastBlock?.matches("pre") ? lastBlock.querySelector("code") : null;
            (inlineTail ? lastBlock : (codeTail || output)).appendChild(streamTail);
          }
          streamTail.textContent += pendingDelta;
        }
      }
      pendingDelta = "";
      pendingHtml = "";
      if (changed && follow !== false) { revealLatest(); }
    };
    var replaceOutput = function (text, html) {
      clearPendingDelta();
      output.classList.remove("is-streaming");
      if (typeof html === "string" && html) {
        return showMarkdown(html);
      }
      if (streamedHtml || output.textContent !== text) {
        clearStreamTail();
        streamedHtml = "";
        output.classList.remove("has-markdown");
        output.textContent = text;
        return true;
      }
      return false;
    };
    var append = function (text, html) {
      if (!text) { return; }
      if (typeof html === "string" && html) {
        pendingHtml = html;
        pendingDelta = "";
      } else {
        pendingDelta += text;
      }
      if (!output.classList.contains("is-streaming") || showingNoProgress) {
        setActivity("", text, "running", undefined, currentCompletedActivities, 0);
        output.classList.add("is-streaming");
      } else {
        scheduleNoProgress(0, "running");
      }
      scheduleFlush();
    };
    var updateProposalSteps = function (steps, active) {
      var meter = document.getElementById("pi-proposal-preparation-meter");
      var summary = document.getElementById("pi-proposal-preparation-summary");
      if (meter === null || summary === null || !Array.isArray(steps)) { return; }
      var completed = 0;
      steps.forEach(function (step, index) {
        var state = !active && step.state === "running" ? "blocked" : step.state;
        if (state === "completed") { completed += 1; }
        var row = document.getElementById("pi-proposal-step-" + (index + 1));
        var label = row?.querySelector("[data-proposal-step-label]");
        if (row && label && Object.hasOwn(PROPOSAL_STEP_LABELS, state)) {
          row.setAttribute("data-step-state", state);
          label.textContent = !active && state === "pending" ? "未报告" : PROPOSAL_STEP_LABELS[state];
        }
      });
      meter.value = completed;
      var text = "已完成 " + completed + " / " + steps.length + " 步";
      if (summary.textContent !== text) { summary.textContent = text; }
    };
    var handleMessage = function (message) {
      var event;
      try { event = JSON.parse(message.data); }
      catch (error) { return; }
      if (!event || typeof event.type !== "string" ||
          !Number.isInteger(event.sequence) ||
          event.sequence <= lastSequence) { return; }
      lastSequence = event.sequence;
      if (event.type === "snapshot") {
        updateProposalSteps(event.proposal_steps, true);
        publicQuery.show(event.public_query);
        attachmentSave.show(event.attachment_save);
        var hadResponse = Boolean(streamedHtml || output.textContent);
        var changed = replaceOutput(
          typeof event.text === "string" ? event.text : "",
          event.html
        );
        setActivity(
          event.activity,
          output.textContent,
          event.state,
          event.retry,
          event.completed_activities,
          event.progress_age_ms
        );
        setInputQueue(event.input_queue);
        setAgentContext(event.context);
        showActiveModelSettings(event.model_settings);
        if (changed) {
          if (event.text) {
            if (!hadResponse) { syncFollowLatest(); }
            revealLatest();
          }
          else { waitingForLatest = false; showLatestButton(); }
        }
        return;
      }
      if (event.type === "delta") {
        append(
          typeof event.delta === "string" ? event.delta : "",
          event.html
        );
        return;
      }
      if (event.type !== "done" || !event.request) { return; }
      finished = true;
      publicQuery.show(null);
      attachmentSave.show(null);
      clearNoProgressTimer();
      source.close();
      source = null;
      var request = event.request;
      updateProposalSteps(request.proposal_steps, false);
      setAgentContext(request.context);
      showActiveModelSettings(request.model_settings);
      var results = document.getElementById("pi-agent-results");
      if (request.state !== "settled" || results === null || typeof event.results_html !== "string") {
        openAgentResultPage();
        return;
      }
      agentResultShown = true;
      var response = typeof request.response === "string" ? request.response : "";
      var responseHtml = typeof request.response_html === "string"
        ? request.response_html
        : "";
      title.textContent = "答复";
      panel.className = "mobile-card mobile-agent-response";
      var responseChanged = replaceOutput(
        response || "已完成，没有文字答复。",
        responseHtml
      );
      liveStatus.textContent = "";
      if (liveHistory !== null) {
        liveHistory.textContent = "";
        liveHistory.hidden = true;
      }
      setInputQueue(null);
      panel.setAttribute("aria-busy", "false");
      var state = document.getElementById("pi-agent-state");
      if (state !== null) {
        state.textContent = "已完成";
        state.hidden = false;
      }
      var heading = document.getElementById("pi-agent-request-title");
      if (heading !== null) { heading.textContent = "已回复"; }
      var working = document.getElementById("pi-agent-working");
      if (working !== null) { working.hidden = true; }
      var actions = document.getElementById("pi-agent-active-actions");
      if (actions !== null) { actions.hidden = true; }
      results.innerHTML = event.results_html;
      if (request.delegations?.length) { wireDelegationCards(results); }
      wireReplySpeech();
      status("");
      wire("pi-agent-forget", forgetAgentRequest, "正在清除…");
      wire("pi-agent-compact", compactAgentContext, "正在整理…");
      if (responseChanged) { revealLatest(); }
    };
    var handleError = function () {
      clearNoProgressTimer();
      flushDelta(streamGeneration);
      output.classList.remove("is-streaming");
      if (refreshLink !== null) { refreshLink.hidden = false; }
      liveStatus.textContent = source.readyState === 2
        ? "实时连接已关闭，可刷新状态"
        : "连接已断开，正在重连";
    };
    var recoverStreamSession = async function (connection) {
      var acceptedPath = "/mobile/agent/" + encodeURIComponent(id) + "?accepted=1";
      try {
        var response;
        try {
          response = await request(acceptedPath);
        } catch (error) {
          if (error.message !== "unauthenticated" || source !== connection) { return; }
          await restoreDeviceSession();
          if (source !== connection) { return; }
          response = await request(acceptedPath);
        }
        if (source !== connection || response?.accepted !== true) { return; }
        connection.close();
        liveStatus.textContent = "正在恢复实时答复";
        connect();
      } catch (error) { /* The original refresh link remains available. */ }
    };
    var connect = function () {
      var connection = new window.EventSource(
        agentBasePath + "/" + encodeURIComponent(id) + "/events"
      );
      source = connection;
      connection.onopen = function () {
        if (source === connection) {
          attemptedSessionRecovery = false;
          lastSequence = -1;
          if (refreshLink !== null) { refreshLink.hidden = true; }
        }
      };
      connection.onmessage = function (message) {
        if (source === connection) { handleMessage(message); }
      };
      connection.onerror = function () {
        if (source !== connection) { return; }
        handleError();
        if (connection.readyState === 2 && !attemptedSessionRecovery) {
          attemptedSessionRecovery = true;
          void recoverStreamSession(connection);
        }
      };
    };
    var disconnect = function () {
      if (source === null) { return; }
      clearNoProgressTimer();
      flushDelta(streamGeneration, false);
      source.close();
      source = null;
    };
    var resume = function () {
      if (finished || source !== null || document.visibilityState === "hidden") { return; }
      liveStatus.textContent = "正在恢复实时答复";
      if (refreshLink !== null) { refreshLink.hidden = true; }
      attemptedSessionRecovery = false;
      connect();
    };
    var onVisibility = function () {
      if (document.visibilityState === "hidden") { disconnect(); }
      else { resume(); }
    };
    var onOffline = function () {
      if (finished || source === null) { return; }
      disconnect();
      if (refreshLink !== null) { refreshLink.hidden = false; }
      liveStatus.textContent = "网络已断开，恢复后会接上答复";
    };
    var onPageShow = function (event) { if (event.persisted) { resume(); } };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", resume);
    window.addEventListener("pagehide", disconnect);
    window.addEventListener("pageshow", onPageShow);
    disposeAgentStream = function () {
      disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("scroll", syncFollowLatest);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", resume);
      window.removeEventListener("pagehide", disconnect);
      window.removeEventListener("pageshow", onPageShow);
    };
    connect();
  };
  var pendingSupplement;
  var supplementAgentRequest = async function () {
    var input = document.getElementById("pi-agent-supplement");
    var text = input === null ? "" : String(input.value);
    var id = activeAgentRequestId();
    if (!text.trim()) {
      status("请先写下引导内容", true);
      return;
    }
    if (!id) {
      status("请求标识缺失，请刷新页面后重试", true);
      return;
    }
    if (!pendingSupplement || pendingSupplement.requestId !== id || pendingSupplement.text !== text) {
      pendingSupplement = { requestId: id, id: crypto.randomUUID(), text: text };
    }
    var supplement = pendingSupplement;
    var send = function () {
      return request("/mobile/agent/" + encodeURIComponent(id) + "/supplement", {
        method: "POST",
        body: JSON.stringify({ supplement_id: supplement.id, text: text })
      });
    };
    status("正在发送引导…");
    try {
      try {
        await send();
      } catch (error) {
        if (error.message !== "unauthenticated") { throw error; }
        await restoreDeviceSession();
        await send();
      }
      if (pendingSupplement === supplement) {
        pendingSupplement = undefined;
        if (input.value === text) { input.value = ""; }
      }
      status("Pi 已收到引导。");
    } catch (error) {
      if (error && error.message === "precondition_failed") {
        status("本次处理已结束。", true);
        return;
      }
      status("暂时无法确认引导是否送达。再次发送相同文字会核对同一条引导。", true);
    }
  };
  var stopAgentRequest = async function () {
    if (agentResultShown) { return; }
    var id = activeAgentRequestId();
    if (!id) {
      status("请求标识缺失，请刷新页面后重试", true);
      return;
    }
    status("正在停止…");
    var version = agentNavigationVersion;
    var path = "/mobile/agent/" + encodeURIComponent(id);
    var response;
    var checked = false;
    try {
      response = await request(path + "/stop", {
        method: "POST",
        body: "{}"
      });
      if (!response?.request?.state) { throw new Error("stop_result_unconfirmed"); }
    } catch (error) {
      checked = true;
      try {
        try {
          response = await request(path);
        } catch (readError) {
          if (readError.message !== "unauthenticated") { throw readError; }
          await restoreDeviceSession();
          response = await request(path);
        }
      } catch (readError) {
        if (version === agentNavigationVersion && !agentResultShown) { status("暂时无法核实停止结果。重新联网后可查看原请求。", true); }
        return;
      }
    }
    if (version !== agentNavigationVersion || agentResultShown) { return; }
    var state = response && response.request && response.request.state;
    var outcome = {
      cancelled: "已停止本次处理。",
      settled: "本次处理已完成。",
      failed: "本次处理失败，已打开原请求。",
      interrupted: "本次处理已中断，已打开原请求。",
      needs_review: "本次处理结果待核对，已打开原请求。"
    }[state];
    if (outcome) {
      status(outcome);
      openAgentResultPage();
      return;
    }
    status(checked
      ? "原请求仍显示正在处理。如需停止，请再点一次。"
      : "正在等待停止结果。");
  };
  var forgetAgentRequest = async function () {
    var match = /^\/mobile\/agent\/([^/]+)\/page$/u.exec(window.location.pathname);
    var id = match === null ? "" : decodeURIComponent(match[1]);
    if (!id) {
      status("请求标识缺失，请刷新页面后重试", true);
      return;
    }
    if (!window.confirm("清除后不能再继续这段对话。确定要清除吗？")) {
      return;
    }
    status("正在清除这段对话…");
    await request("/mobile/agent/" + encodeURIComponent(id) + "/forget", {
      method: "POST",
      body: "{}"
    });
    await openAgentView("/mobile/agent/page", "replace");
  };
  var compactAgentContext = async function () {
    var button = document.getElementById("pi-agent-compact");
    var feedback = document.getElementById("pi-agent-compact-status");
    var id = button && button.getAttribute("data-request-id");
    if (!id || feedback === null) { return; }
    feedback.textContent = "";
    try {
      var result = await request("/mobile/agent/" + encodeURIComponent(id) + "/context/compact", {
        method: "POST",
        body: "{}"
      });
      setAgentContext(result.request.context);
      feedback.textContent = "已整理较早内容，可以继续对话。";
    } catch (error) {
      var code = error && error.message;
      feedback.textContent = code === "precondition_failed"
        ? "当前无需整理，或已在处理。可刷新查看。"
        : "未能确认整理完成。可刷新查看，原对话仍可继续。";
    }
  };
  var clearQueuedInput = async function () {
    var id = activeAgentRequestId();
    if (!id) {
      status("请求标识缺失，请刷新页面后重试", true);
      return;
    }
    status("正在撤回排队引导…");
    try {
      await request("/mobile/agent/" + encodeURIComponent(id) + "/queue/clear", {
        method: "POST",
        body: "{}"
      });
      pendingSupplement = undefined;
      status("排队引导已清空，本次处理继续。");
    } catch (error) {
      if (error && error.message === "precondition_failed") {
        status("排队中的引导已不存在，当前处理继续。", true);
        return;
      }
      throw error;
    }
  };
  var wireAgentSubmitShortcut = function (inputId, buttonId) {
    var input = document.getElementById(inputId);
    var button = document.getElementById(buttonId);
    if (input === null || button === null ||
        typeof input.addEventListener !== "function") { return; }
    input.addEventListener("keydown", function (event) {
      if (event.key !== "Enter" || event.isComposing ||
          (!event.ctrlKey && !event.metaKey)) { return; }
      event.preventDefault();
      if (!button.disabled) button.click();
    });
  };
  var approveProposal = async function () {
    var button = document.getElementById("pi-proposal-approve");
    var proposalId = button === null
      ? ""
      : String(button.getAttribute("data-proposal-id") || "");
    if (!proposalId) {
      status("提案信息不完整，请刷新后重试。", true);
      return;
    }
    status("正在提交提案…");
    var version = agentNavigationVersion;
    var response = await request(
      "/mobile/proactive/" + encodeURIComponent(proposalId) + "/approve",
      { method: "POST", headers: agentRequestHeaders, body: "{}" }
    );
    if (version !== agentNavigationVersion) { return; }
    var requestView = response && response.request;
    if (!requestView || typeof requestView.request_id !== "string" ||
        !requestView.request_id) {
      status("无法确认提案是否已开始处理，请返回首页查看。", true);
      return;
    }
    await openAcceptedAgentRequest(
      agentBasePath + "/" + encodeURIComponent(requestView.request_id) + "/page", response.request_html
    );
  };
  var saveProposalDecision = async function (action) {
    var button = document.getElementById("pi-proposal-" + action);
    var proposalId = button && button.getAttribute("data-proposal-id");
    if (!proposalId) return;
    var version = agentNavigationVersion;
    var href = window.location.pathname + window.location.search;
    await request("/mobile/proactive/" + encodeURIComponent(proposalId) + "/" + action, {
      method: "POST", body: "{}"
    });
    if (version === agentNavigationVersion) { await openAgentView(href, "replace"); }
  };
  var watchProposalRevision = function (button, submitting) {
    var progress = document.getElementById("pi-proposal-revision-progress");
    var meter = document.getElementById("pi-proposal-revision-meter");
    var stage = document.getElementById("pi-proposal-revision-stage");
    var path = "/mobile/proactive/" + encodeURIComponent(button.getAttribute("data-proposal-id")) + "/revise";
    var version = agentNavigationVersion;
    var watching = Boolean(progress && meter && stage);
    var timer;
    var show = function (completed, text) {
      if (!progress || !meter || !stage) { return; }
      progress.hidden = false;
      meter.value = completed;
      if (stage.textContent !== text) { stage.textContent = text; }
    };
    var stop = function () {
      watching = false;
      if (timer !== undefined) { window.clearTimeout(timer); }
    };
    var refresh = async function () {
      if (!watching || version !== agentNavigationVersion) { return; }
      try {
        var snapshot = await request(path);
        if (!watching || version !== agentNavigationVersion) { return; }
        if (snapshot?.phase === "saved") {
          await openAgentView(snapshot.href, "replace");
          stop();
          return;
        }
        if (snapshot?.phase === "idle" && !submitting) {
          stop();
          progress.hidden = true;
          button.disabled = false;
          status("这次修改未保存新版，原提案仍可查看。", true);
          return;
        }
        var current = snapshot && PROPOSAL_REVISION_STAGES[snapshot.phase];
        if (current) { show(current.value, current.label); }
      } catch { /* Retry when the connection is available. */ }
      if (watching && version === agentNavigationVersion) { timer = window.setTimeout(refresh, 2000); }
    };
    if (watching) {
      if (submitting) { show(0, "正在核对提案来源"); }
      else { button.disabled = true; }
      timer = window.setTimeout(refresh, 1000);
    }
    return { path: path, show: show, stop: stop };
  };
  var reviseProposal = async function () {
    var button = document.getElementById("pi-proposal-revise");
    var input = document.getElementById("pi-proposal-feedback");
    var feedback = input.value.trim();
    if (!feedback) {
      status("请先填写修改意见。", true);
      input.focus();
      return;
    }
    var progress = document.getElementById("pi-proposal-revision-progress");
    var version = agentNavigationVersion;
    status("");
    var watcher = watchProposalRevision(button, true);
    var result;
    var revise = function () {
      return request(watcher.path, {
        method: "POST", body: JSON.stringify({ feedback: feedback })
      });
    };
    try {
      try {
        result = await revise();
      } catch (error) {
        if (error.message !== "unauthenticated") { throw error; }
        await restoreDeviceSession();
        result = await revise();
      }
    } catch (error) {
      if (version !== agentNavigationVersion) { return; }
      if (progress) { progress.hidden = true; }
      var messages = {
        revision_conflict: "提案或来源已变化，请返回「提案」查看最新版本。",
        precondition_failed: "这条提案暂不能修改，请返回「提案」查看当前状态。",
        semantic_output_invalid: "Pi 没有生成可保存的新版。原提案和修改意见已保留。",
        local_model_unavailable: "模型暂时不可用。修改意见已保留，稍后可重试。",
        payload_too_large: "这次修改过长。请缩短修改意见后重试。",
        invalid_request: "修改意见须在 1 到 1,000 字之间。"
      };
      status(messages[error.message] || "还未确认新版提案。修改意见仍在，可以重试。", true);
      return;
    } finally {
      watcher.stop();
    }
    if (version === agentNavigationVersion) {
      watcher.show(3, "新版已保存");
      await openAgentView(result.href, "replace");
    }
  };
  var toggleProactiveWatch = async function () {
    var button = document.getElementById("pi-proposals-watch-toggle");
    var version = agentNavigationVersion;
    status("");
    var response = await request("/mobile/agent/proposals/settings", {
      method: "POST",
      body: JSON.stringify({
        paused: button.dataset.pause === "true",
        expected_revision: Number(button.dataset.revision)
      })
    });
    if (version !== agentNavigationVersion) { return; }
    var watch = response.watch;
    var paused = watch.state === "paused";
    var label = WATCH_STATUS_LABELS[paused ? "paused" : watch.quiet_now ? "quiet" : "enabled"];
    button.dataset.pause = String(!paused);
    button.dataset.revision = String(watch.revision);
    button.textContent = paused ? "恢复调研" : "暂停调研";
    document.getElementById("pi-proposals-watch-state").textContent = "主动调研 · " + label;
  };
  var refreshPlan = async function (targetId, message, planHtml, unknownDispatch) {
    if (!planHeaders) {
      window.location.reload();
      return;
    }
    var stillHere = currentWorkspaceView();
    try {
      var next = typeof planHtml === "string"
        ? parseMobilePage(planHtml, page)
        : await readMobilePage(window.location.pathname + window.location.search, page);
      if (!stillHere()) { return; }
      var nextId = next.querySelector('meta[name="pi-plan-id"]');
      var currentMain = document.querySelector("main");
      var nextMain = next.querySelector("main");
      if (!currentMain || !nextMain || !nextId || nextId.content !== meta("pi-plan-id")) {
        throw new Error("request_view_unavailable");
      }
      syncMobilePageMeta(next, ["pi-csrf", ...planMetaNames]);
      currentMain.replaceWith(nextMain);
      wirePlanActions();
      wireReconcileButtons(nextMain);
      if (unknownDispatch && !document.getElementById(planReceiptId)) {
        document.getElementById("pi-dispatch")?.remove();
        offerReload("执行结果尚未确认，暂未找到回执。请刷新原记录核对。");
      } else {
        status(message);
      }
      var target = document.getElementById(targetId) || document.getElementById(planStateId);
      if (target !== null) {
        target.classList.add("mobile-action-updated");
        if (target.tagName !== "BUTTON") { target.tabIndex = -1; }
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "nearest" });
      }
    } catch (error) {
      if (!stillHere()) { return; }
      ["pi-approve", "pi-dispatch", "pi-return"].forEach(function (id) { document.getElementById(id)?.remove(); });
      offerReload(message + "暂时无法取得最新详情，请重新加载原记录。");
    }
  };
  var approve = async function () {
    var stillHere = currentWorkspaceView();
    var base = planPath();
    status("正在确认本设备…");
    var issued = await request(base + "/challenge", {
      method: "POST",
      body: JSON.stringify({})
    });
    if (!stillHere()) { return; }
    var preview = issued.preview;
    var proof;
    if (preview.confirmation) {
      if (String(preview.plan_revision) !== meta("pi-plan-revision")) {
        throw new Error("revision_conflict");
      }
      proof = { confirmation: preview.confirmation };
    } else {
      status("请完成设备验证…");
      proof = await assertion(hexToBytes(preview.challenge_digest));
    }
    if (!stillHere()) { return; }
    var response = await request(base + "/approve", {
      method: "POST",
      headers: planHeaders,
      body: JSON.stringify({
        challenge_id: preview.challenge_id,
        expected_revision: preview.plan_revision,
        ...proof
      })
    });
    if (!stillHere()) { return; }
    status("方案已批准，待执行。");
    await refreshPlan("pi-dispatch", "方案已批准，待执行。", response?.plan_html);
  };
  var offerDispatchReview = function () {
    if (inlinePlan) {
      status("执行结果尚未确认，正在打开原回执…", true);
      return refreshPlan(planReceiptId, "已打开原回执，请查看当前状态。", undefined, true);
    }
    status("执行结果尚未确认。请先核验原执行记录。", true);
    var target = document.getElementById("pi-status");
    if (target !== null) {
      var link = document.createElement("a");
      link.href = "/mobile/ledger";
      link.textContent = "打开执行记录";
      target.appendChild(link);
    }
  };
  var dispatch = async function () {
    var dispatchButton = document.getElementById("pi-dispatch");
    if (dispatchButton === null || dispatchButton.disabled) { return; }
    var approvalId = meta("pi-approval-id");
    var ready = page === "plan"
      ? Boolean(approvalId)
      : meta("pi-dispatch-ready") === "1";
    if (!ready) { status("没有可用的批准记录", true); return; }
    var stillHere = currentWorkspaceView();
    var body = { expected_revision: Number(meta("pi-plan-revision")) };
    if (approvalId) { body.approval_id = approvalId; }
    dispatchButton.disabled = true;
    var finished = inlinePlan ? showProgress(dispatchButton, "正在执行…") : null;
    status("正在执行方案…");
    try {
      var response = await request(planPath() + "/dispatch", {
        method: "POST",
        headers: planHeaders,
        body: JSON.stringify(body)
      });
      if (!stillHere()) { return; }
      var receipt = response && response.dispatch;
      var planId = meta("pi-plan-id");
      if (!receipt || typeof receipt.plan_id !== "string" || !receipt.plan_id ||
          (planId && receipt.plan_id !== planId)) {
        throw new Error("dispatch_result_unconfirmed");
      }
      status("执行请求已提交；结果需另行核验。");
      await refreshPlan(planReceiptId, "执行请求已提交，请查看本次回执。", response.plan_html);
    } catch (error) {
      if (stillHere()) { await offerDispatchReview(); }
    } finally {
      if (finished !== null) { finished(); }
    }
  };
  var returnForRevision = async function () {
    var stillHere = currentWorkspaceView();
    var revision = Number(meta("pi-plan-revision"));
    var select = document.getElementById("pi-return-reason");
    var reason = select === null ? "defer" : select.value;
    status("正在退回修改…");
    var response = await request(planPath() + "/return", {
      method: "POST",
      headers: planHeaders,
      body: JSON.stringify({ expected_revision: revision, reason: reason })
    });
    if (stillHere()) { await refreshPlan(planStateId, "已退回修改。", response?.plan_html); }
  };
  var reviseDraft = async function () {
    var draftId = meta("pi-draft-id");
    var revision = Number(meta("pi-draft-revision"));
    var subjectInput = document.getElementById("pi-draft-subject");
    var bodyInput = document.getElementById("pi-draft-body");
    if (!draftId || subjectInput === null || bodyInput === null) {
      status("草稿编辑器不可用", true);
      return;
    }
    status("正在保存草稿修订…");
    var response = await request("/mobile/drafts/revise", {
      method: "POST",
      body: JSON.stringify({
        draft_id: draftId,
        expected_revision: revision,
        subject: subjectInput.value,
        body: bodyInput.value
      })
    });
    var result = response.result || {};
    await refreshActionView(
      "草稿已保存为新版本；旧批准和本设备确认已失效，需要重新准备预览。"
    );
  };
  var bindCommitment = async function () {
    var draftId = meta("pi-draft-id");
    var revision = Number(meta("pi-draft-revision"));
    var select = document.getElementById("pi-draft-commitment");
    if (!draftId || select === null) {
      status("事务绑定不可用", true);
      return;
    }
    var parts = String(select.value).split("|");
    var commitmentId = parts[0];
    var commitmentRevision = Number(parts[1]);
    if (!commitmentId || !commitmentRevision) {
      status("请选择已确认事务", true);
      return;
    }
    status("正在绑定来源事务…");
    await request("/mobile/drafts/bind", {
      method: "POST",
      body: JSON.stringify({
        draft_id: draftId,
        expected_revision: revision,
        commitment_id: commitmentId,
        expected_commitment_revision: commitmentRevision
      })
    });
    await refreshActionView("已绑定来源事务；草稿内容未变，也未生成方案或批准。");
  };
  var triageInbox = async function () {
    var inboxId = meta("pi-inbox-id");
    var revision = Number(meta("pi-inbox-revision"));
    if (!inboxId || !revision) {
      status("来源信息不完整，请刷新页面后重试", true);
      return;
    }
    status("正在整理事务候选…");
    await request("/mobile/inbox/" + encodeURIComponent(inboxId) + "/triage", {
      method: "POST",
      body: JSON.stringify({ expected_revision: revision })
    });
    await refreshActionView("已生成事务候选；请核对后确认。");
  };
  var confirmInboxCommitment = async function () {
    var inboxId = meta("pi-inbox-id");
    var commitmentId = meta("pi-commitment-id");
    var revision = Number(meta("pi-commitment-revision"));
    if (!inboxId || !commitmentId || !revision) {
      status("事务候选信息不完整，请刷新页面后重试", true);
      return;
    }
    status("正在确认此事务…");
    await request("/mobile/inbox/" + encodeURIComponent(inboxId) + "/confirm", {
      method: "POST",
      body: JSON.stringify({
        commitment_id: commitmentId,
        expected_revision: revision
      })
    });
    await refreshActionView("事务已确认。");
  };
  var submitFact = async function (action) {
    var factId = meta("pi-fact-id");
    var revision = Number(meta("pi-fact-revision"));
    if (!factId || !revision) {
      status("记忆信息不完整，请刷新页面后重试", true);
      return;
    }
    var messages = {
      confirm: ["正在确认记忆…", "已确认记住。"],
      reject: ["正在忽略记忆…", "已忽略这条记忆。"],
      "stop-use": ["正在停止使用…", "已停止使用这条记忆。"]
    }[action];
    status(messages[0]);
    await request(
      "/mobile/facts/" + encodeURIComponent(factId) + "/" + action,
      {
        method: "POST",
        body: JSON.stringify({ expected_revision: revision })
      }
    );
    await refreshActionView(messages[1]);
  };
  var confirmFactCandidate = function () {
    return submitFact("confirm");
  };
  var rejectFactCandidate = function () {
    return submitFact("reject");
  };
  var activeDocument = null;
  var clearDocumentPreview = function () {
    activeDocument = null;
    var preview = document.getElementById("pi-document-preview");
    if (preview !== null) { preview.hidden = true; }
  };
  var readCloudDocument = async function () {
    var input = document.getElementById("pi-document-url");
    var url = input === null ? "" : String(input.value).trim();
    if (!url) {
      status("请先粘贴云文档链接", true);
      return;
    }
    clearDocumentPreview();
    status("正在读取云文档…");
    var response = await request("/mobile/documents/read", {
      method: "POST",
      body: JSON.stringify({ url: url })
    });
    var preview = response && response.preview;
    if (!preview || typeof preview.document_id !== "string" ||
        typeof preview.title !== "string" ||
        typeof preview.content !== "string" ||
        typeof preview.source_url !== "string" ||
        !/^https:\/\//i.test(preview.source_url) ||
        !Number.isInteger(preview.revision) ||
        typeof preview.content_digest !== "string") {
      status("文档服务返回了无法识别的结果", true);
      return;
    }
    activeDocument = {
      url: url,
      document_id: preview.document_id,
      revision: preview.revision,
      content_digest: preview.content_digest
    };
    var title = document.getElementById("pi-document-title");
    var content = document.getElementById("pi-document-content");
    var source = document.getElementById("pi-document-source");
    var open = document.getElementById("pi-document-open");
    var panel = document.getElementById("pi-document-preview");
    if (title === null || content === null || source === null ||
        open === null || panel === null) {
      status("预览页面不可用，请刷新后重试", true);
      return;
    }
    title.textContent = preview.title;
    content.textContent = preview.content;
    source.textContent = String(preview.provider || "云文档") + " · " +
      String(preview.account_label || "已授权账户") + " · 版本 " + preview.revision;
    open.href = preview.source_url;
    open.target = "_blank";
    panel.hidden = false;
    status("预览已读取。确认内容后，再决定是否加入收集箱。");
  };
  var addCloudDocumentToInbox = async function () {
    var selected = activeDocument;
    if (!selected) {
      status("请先读取文档预览", true);
      return;
    }
    status("正在核对文档版本并加入收集箱…");
    var response = await request("/mobile/documents/add", {
      method: "POST",
      body: JSON.stringify({
        url: selected.url,
        expected_document_id: selected.document_id,
        expected_revision: selected.revision,
        expected_content_digest: selected.content_digest
      })
    });
    var inbox = response && response.inbox;
    if (!inbox || typeof inbox.inbox_item_id !== "string" || !inbox.inbox_item_id) {
      status("无法确认是否已加入收集箱，请返回后检查来源列表。", true);
      return;
    }
    window.location.assign(
      "/mobile/inbox/" + encodeURIComponent(inbox.inbox_item_id) + "/page"
    );
  };
  var activeConversation = null;
  var conversationMessages = null;
  var conversationMessageSeen = null;
  var conversationDateTimeValue = function (date) {
    var pad = function (value) { return String(value).padStart(2, "0"); };
    return String(date.getFullYear()) + "-" + pad(date.getMonth() + 1) + "-" +
      pad(date.getDate()) + "T" + pad(date.getHours()) + ":" + pad(date.getMinutes());
  };
  var setConversationRange = function (hours) {
    var start = document.getElementById("pi-conversation-start");
    var end = document.getElementById("pi-conversation-end");
    if (start === null || end === null) { return; }
    var to = new Date();
    var from = new Date(to.getTime() - hours * 60 * 60 * 1000);
    start.value = conversationDateTimeValue(from);
    end.value = conversationDateTimeValue(to);
  };
  var clearConversationPreview = function () {
    activeConversation = null;
    conversationMessages = null;
    conversationMessageSeen = null;
    var preview = document.getElementById("pi-conversation-preview");
    var list = document.getElementById("pi-conversation-messages");
    var more = document.getElementById("pi-conversation-more");
    if (preview !== null) { preview.hidden = true; }
    if (list !== null) {
      while (list.firstChild !== null) { list.removeChild(list.firstChild); }
    }
    if (more !== null) { more.hidden = true; }
  };
  var loadConversations = async function () {
    var select = document.getElementById("pi-conversation-id");
    if (select === null) { return; }
    status("正在读取可用群聊…");
    var response = await request("/mobile/conversations/available");
    var conversations = response && Array.isArray(response.conversations)
      ? response.conversations : [];
    while (select.firstChild !== null) { select.removeChild(select.firstChild); }
    if (conversations.length === 0) {
      var empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "没有可读取的群聊";
      select.appendChild(empty);
      select.disabled = true;
      status("当前没有可读取的群聊。", true);
      return;
    }
    for (var index = 0; index < conversations.length; index += 1) {
      var conversation = conversations[index] || {};
      if (typeof conversation.conversation_id !== "string" ||
          typeof conversation.title !== "string") { continue; }
      var option = document.createElement("option");
      option.value = conversation.conversation_id;
      option.textContent = conversation.title +
        (conversation.kind === "group" ? "（群聊）" : "（单聊）");
      select.appendChild(option);
    }
    select.disabled = select.options.length === 0;
    status("选择群聊和时间范围后读取消息。");
  };
  var conversationTime = function (value) {
    var parsed = new Date(String(value));
    return Number.isNaN(parsed.getTime())
      ? String(value)
      : parsed.toLocaleString("zh-CN", {
          month: "numeric",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit"
        });
  };
  var appendConversationMessage = function (message, context) {
    if (conversationMessageSeen[message.message_id]) { return false; }
    conversationMessageSeen[message.message_id] = true;
    var card = document.createElement("section");
    card.className = "mobile-card mobile-conversation-message";
    var meta = document.createElement("p");
    meta.className = "meta";
    meta.textContent = String(message.sender_label) + " · " +
      conversationTime(message.sent_at);
    var content = document.createElement("p");
    content.className = "mobile-conversation-content";
    content.textContent = String(message.content);
    var actions = document.createElement("div");
    actions.className = "mobile-actions";
    var add = document.createElement("button");
    add.type = "button";
    add.textContent = "加入收集箱";
    add.addEventListener("click", function () {
      runWithProgress(add, "正在加入…", async function () {
        var response = await request("/mobile/conversations/add", {
          method: "POST",
          body: JSON.stringify({
            conversation_id: context.conversation_id,
            message_id: message.message_id,
            start_at: context.start_at,
            end_at: context.end_at,
            expected_sent_at: message.sent_at,
            expected_content_digest: message.content_digest
          })
        });
        var inbox = response && response.inbox;
        if (!inbox || typeof inbox.inbox_item_id !== "string" || !inbox.inbox_item_id) {
          status("无法确认是否已加入收集箱，请返回后检查来源列表。", true);
          return;
        }
        window.location.assign(
          "/mobile/inbox/" + encodeURIComponent(inbox.inbox_item_id) + "/page"
        );
      }).catch(actionError);
    });
    actions.appendChild(add);
    if (meta("pi-conversation-reply") === "1") {
      var reply = document.createElement("button");
      reply.type = "button";
      reply.textContent = "回复";
      reply.addEventListener("click", function () {
        if (card.querySelector(".mobile-reply-compose") !== null) { return; }
        var compose = document.createElement("section");
        compose.className = "mobile-reply-compose";
        var label = document.createElement("label");
        label.textContent = "回复内容";
        var input = document.createElement("textarea");
        input.rows = 3;
        input.maxLength = 150000;
        input.placeholder = "输入回复内容";
        label.appendChild(input);
        var composeActions = document.createElement("div");
        composeActions.className = "mobile-actions";
        var previewButton = document.createElement("button");
        previewButton.type = "button";
        previewButton.textContent = "预览回复";
        previewButton.addEventListener("click", function () {
          var body = input.value.trim();
          if (!body) {
            status("请输入回复内容", true);
            input.focus();
            return;
          }
          runWithProgress(previewButton, "正在生成预览…", async function () {
            var response = await request("/mobile/conversations/reply", {
              method: "POST",
              body: JSON.stringify({
                conversation_id: context.conversation_id,
                message_id: message.message_id,
                start_at: context.start_at,
                end_at: context.end_at,
                expected_sent_at: message.sent_at,
                expected_content_digest: message.content_digest,
                body: body,
                expires_in_ms: 600000
              })
            });
            var plan = response && response.plan;
            if (!plan || typeof plan.plan_id !== "string" || !plan.plan_id) {
              status("无法创建回复预览，请刷新后重试。", true);
              return;
            }
            window.location.assign(
              "/mobile/message/plans/" + encodeURIComponent(plan.plan_id) + "/page"
            );
          }).catch(actionError);
        });
        composeActions.appendChild(previewButton);
        compose.appendChild(label);
        compose.appendChild(composeActions);
        card.appendChild(compose);
        input.focus();
      });
      actions.appendChild(reply);
    }
    card.appendChild(meta);
    card.appendChild(content);
    card.appendChild(actions);
    conversationMessages.appendChild(card);
    return true;
  };
  var readConversationPage = async function (cursor, firstPage) {
    var select = document.getElementById("pi-conversation-id");
    var start = document.getElementById("pi-conversation-start");
    var end = document.getElementById("pi-conversation-end");
    var requestBody;
    if (firstPage) {
      if (select === null || !select.value) {
        status("请先选择群聊", true);
        return;
      }
      if (start === null || end === null || !start.value || !end.value) {
        status("请选择开始和结束时间", true);
        return;
      }
      var startAt = new Date(start.value);
      var endAt = new Date(end.value);
      if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) ||
          endAt <= startAt) {
        status("结束时间必须晚于开始时间", true);
        return;
      }
      clearConversationPreview();
      activeConversation = {
        conversation_id: select.value,
        start_at: startAt.toISOString(),
        end_at: endAt.toISOString()
      };
      conversationMessages = document.getElementById("pi-conversation-messages");
      conversationMessageSeen = {};
      requestBody = {
        conversation_id: activeConversation.conversation_id,
        start_at: activeConversation.start_at,
        end_at: activeConversation.end_at,
        limit: 20
      };
    } else {
      if (!activeConversation || !cursor) { return; }
      requestBody = {
        conversation_id: activeConversation.conversation_id,
        start_at: activeConversation.start_at,
        end_at: activeConversation.end_at,
        cursor: cursor,
        limit: 20
      };
    }
    status("正在读取群聊…");
    var response = await request("/mobile/conversations/read", {
      method: "POST",
      body: JSON.stringify(requestBody)
    });
    var page = response && response.page;
    if (!page || !Array.isArray(page.messages) ||
        page.conversation_id !== activeConversation.conversation_id ||
        typeof page.title !== "string" ||
        typeof page.provider !== "string" ||
        typeof page.account_label !== "string") {
      status("群聊服务返回了无法识别的结果", true);
      return;
    }
    var preview = document.getElementById("pi-conversation-preview");
    var source = document.getElementById("pi-conversation-source");
    var openSource = document.getElementById("pi-conversation-open");
    var more = document.getElementById("pi-conversation-more");
    if (preview === null || source === null || openSource === null || more === null ||
        conversationMessages === null) {
      status("群聊页面不可用，请刷新后重试", true);
      return;
    }
    source.textContent = page.title + " · " + page.provider + " · " +
      page.account_label + " · " + conversationTime(page.start_at) + " 至 " +
      conversationTime(page.end_at);
    if (typeof page.source_url === "string" &&
        /^https:\/\//i.test(page.source_url)) {
      openSource.href = page.source_url;
      openSource.hidden = false;
    } else {
      openSource.removeAttribute("href");
      openSource.hidden = true;
    }
    var shown = 0;
    for (var index = 0; index < page.messages.length; index += 1) {
      var message = page.messages[index] || {};
      if (typeof message.message_id !== "string" ||
          typeof message.sent_at !== "string" ||
          typeof message.sender_label !== "string" ||
          typeof message.content !== "string" ||
          typeof message.content_digest !== "string") { continue; }
      if (appendConversationMessage(message, activeConversation)) {
        shown += 1;
      }
    }
    if (firstPage && shown === 0) {
      var empty = document.createElement("p");
      empty.className = "mobile-card";
      empty.textContent = "这段时间没有消息。";
      conversationMessages.appendChild(empty);
    }
    activeConversation.next_cursor = typeof page.next_cursor === "string"
      ? page.next_cursor : null;
    more.hidden = !activeConversation.next_cursor;
    preview.hidden = false;
    status(shown === 0 ? "没有更多消息。" : "已读取 " + shown + " 条消息。");
  };
  var logout = async function () {
    composeDrafts.clear();
    try { await request("/mobile/logout", { method: "POST", body: JSON.stringify({}) }); }
    catch (error) { /* 清理失败仍回到登录页。 */ }
    window.location.assign("/mobile/login?signed_out=1");
  };
  var wireTextContinuation = function () {
    var container = document.getElementById("pi-text-continuation");
    var preview = document.getElementById("pi-text-preview");
    var button = document.getElementById("pi-text-more");
    var progress = document.getElementById("pi-text-progress");
    if (container === null || preview === null || button === null || progress === null) {
      return;
    }
    var href = container.getAttribute("data-preview-href") || "";
    var offset = Number(container.getAttribute("data-preview-offset"));
    var total = Number(container.getAttribute("data-preview-total"));
    var chunkBytes = Number(container.getAttribute("data-preview-chunk-bytes"));
    if (!href || !Number.isSafeInteger(offset) || !Number.isSafeInteger(total) ||
        !Number.isSafeInteger(chunkBytes) || offset < 0 || offset >= total || chunkBytes < 1) {
      container.hidden = true;
      return;
    }
    var decoder = new TextDecoder(container.getAttribute("data-preview-encoding") || "utf-8", { ignoreBOM: true });
    var busy = false;
    var done = false;
    var setProgress = function (text, isError) {
      progress.textContent = text;
      progress.className = isError ? "meta error" : "meta";
    };
    var loadMore = async function () {
      if (busy || done) { return; }
      busy = true;
      button.disabled = true;
      setProgress("正在读取…", false);
      try {
        var end = Math.min(total, offset + chunkBytes) - 1;
        var response = await fetch(href, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          headers: { range: "bytes=" + offset + "-" + end }
        });
        if (response.status !== 206) { throw new Error("range_response_invalid"); }
        var match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") || "");
        if (match === null || Number(match[1]) !== offset || Number(match[2]) !== end ||
            Number(match[3]) !== total) {
          throw new Error("range_response_invalid");
        }
        var bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength !== end - offset + 1) { throw new Error("range_response_incomplete"); }
        var text = decoder.decode(bytes, { stream: true });
        if (text) { preview.appendChild(document.createTextNode(text)); }
        offset = end + 1;
        container.setAttribute("data-preview-offset", String(offset));
        if (offset === total) {
          done = true;
          var tail = decoder.decode();
          if (tail) { preview.appendChild(document.createTextNode(tail)); }
          button.hidden = true;
          setProgress("已显示完整文件。", false);
        } else {
          setProgress("", false);
        }
      } catch (error) {
        setProgress("继续读取失败，请重试。", true);
      } finally {
        busy = false;
        button.disabled = false;
      }
    };
    button.addEventListener("click", function () { loadMore(); });
    if (typeof window.IntersectionObserver === "function") {
      var observer = new window.IntersectionObserver(function (entries) {
        if (entries.some(function (entry) { return entry.isIntersecting; })) {
          loadMore();
        }
      }, { rootMargin: "160px 0px" });
      observer.observe(container);
    }
  };
  var wireMarkdownContinuation = function () {
    var container = document.getElementById("pi-markdown-continuation");
    var preview = document.getElementById("pi-markdown-preview");
    var button = document.getElementById("pi-markdown-more");
    var progress = document.getElementById("pi-markdown-progress");
    if (container === null || preview === null || button === null || progress === null) {
      return;
    }
    var href = container.getAttribute("data-preview-href") || "";
    var offset = Number(container.getAttribute("data-preview-offset"));
    var total = Number(container.getAttribute("data-preview-total"));
    var chunkBytes = Number(container.getAttribute("data-preview-chunk-bytes"));
    if (!href || !Number.isSafeInteger(offset) || !Number.isSafeInteger(total) ||
        !Number.isSafeInteger(chunkBytes) || offset < 1 || offset >= total || chunkBytes < 1) {
      container.hidden = true;
      return;
    }
    var busy = false;
    var done = false;
    var setProgress = function (text, isError) {
      progress.textContent = text;
      progress.className = isError ? "meta error" : "meta";
    };
    var loadMore = async function () {
      if (busy || done) { return; }
      busy = true;
      button.disabled = true;
      setProgress("正在读取…", false);
      try {
        var payload = await request(href + "?offset=" + offset);
        if (payload === null || !Number.isSafeInteger(payload.offset) ||
            payload.offset <= offset || payload.offset > total ||
            Number(payload.total_bytes) !== total || typeof payload.html !== "string") {
          throw new Error("markdown_response_invalid");
        }
        preview.innerHTML = payload.html;
        offset = payload.offset;
        container.setAttribute("data-preview-offset", String(offset));
        if (offset === total) {
          done = true;
          button.hidden = true;
          setProgress("已显示完整文件。", false);
        } else {
          setProgress("", false);
        }
      } catch (error) {
        setProgress("继续读取失败，请重试。", true);
      } finally {
        busy = false;
        button.disabled = false;
      }
    };
    button.addEventListener("click", function () { loadMore(); });
    if (typeof window.IntersectionObserver === "function") {
      var observer = new window.IntersectionObserver(function (entries) {
        if (entries.some(function (entry) { return entry.isIntersecting; })) {
          loadMore();
        }
      }, { rootMargin: "160px 0px" });
      observer.observe(container);
    }
  };
  var refreshLedger = async function (message, isError) {
    if (!supportsAgentNavigation || page !== "ledger") {
      status(message, isError);
      window.location.reload();
      return;
    }
    var updated = await openAgentView(window.location.pathname + window.location.search, "refresh", window.scrollY, undefined, "ledger");
    if (updated === false) { offerReload(message + " 暂时无法更新列表。"); }
    if (updated === true) { status(message, isError); }
  };
  var reconcile = async function (button) {
    var stillHere = currentWorkspaceView();
    var ledger = button.getAttribute("data-ledger") || "";
    var recordId = button.getAttribute("data-record") || "";
    var detailPath = button.getAttribute("data-detail-path");
    var detailPage = detailPath && Object.keys(inlinePlanViews).find(function (name) {
      return inlinePlanViews[name].ledger === ledger;
    });
    var response = await request("/mobile/ledger/reconcile", {
      method: "POST",
      headers: planHeaders || (detailPage ? headersForPlan(inlinePlanViews[detailPage]) : undefined),
      body: JSON.stringify({ ledger: ledger, record_id: recordId })
    });
    if (!stillHere()) { return; }
    var result = response.result || {};
    if (result.outcome === "unsupported") {
      status("这条记录暂时无法核验。", true);
      return;
    }
    if (inlinePlan?.ledger === ledger && recordId === meta("pi-plan-id")) {
      await refreshPlan(planReceiptId, "已查询原回执。", response.plan_html);
      return;
    }
    if (detailPath && result.outcome === "reconciled" && result.record_id === recordId) {
      if (detailPage) { await openAgentView(detailPath, "push", 0, response.plan_html, detailPage); }
      else { window.location.assign(detailPath); }
      return;
    }
    await refreshLedger("已查询原记录。");
  };
  var retryNotification = async function (button) {
    var stillHere = currentWorkspaceView();
    var ledger = button.getAttribute("data-ledger") || "";
    var recordId = button.getAttribute("data-record") || "";
    var response = await request("/mobile/ledger/notification/retry", {
      method: "POST",
      body: JSON.stringify({ ledger: ledger, record_id: recordId })
    });
    if (!stillHere()) { return; }
    var result = response.result || {};
    await refreshLedger(result.outcome === "retried" ? "已请求重发通知。请查看投递状态。" : "未能重发通知。", result.outcome !== "retried");
  };
  var CONFLICT_CODES = [
    "revision_conflict",
    "action_already_dispatched",
    "challenge_invalidated",
    "challenge_consumed",
    "stale_approval",
    "approval_consumed",
    "approval_invalidated",
    "approval_expired",
    "action_expired"
  ];
  var offerReload = function (text) {
    status(text, true);
    var target = document.getElementById("pi-status");
    if (target !== null) {
      var reload = document.createElement("button");
      reload.type = "button";
      reload.textContent = "重新加载";
      reload.addEventListener("click", function () {
        void runWithProgress(reload, "正在读取…", function () {
          return openAgentView(
            window.location.pathname + window.location.search,
            "refresh",
            window.scrollY,
            undefined,
            page
          );
        });
      });
      target.appendChild(reload);
    }
  };
  var actionError = function (error) {
    var code = error && error.message ? error.message : "unknown";
    if (CONFLICT_CODES.indexOf(code) >= 0) {
      offerReload("内容或批准已变化，必须重新加载预览后再操作（" + code + "）。");
      return;
    }
    if (code === "delivery_expired") {
      offerReload("该通知已过期，不能重发；请重新加载后查看当前状态。");
      return;
    }
    if (code === "scope_denied" || code === "forbidden") {
      status("这个来源没有读取权限，请确认分享范围。", true);
      return;
    }
    if (code === "reauth_required" || code === "account_expired") {
      status("来源授权已失效，请在电脑端重新授权后重试。", true);
      return;
    }
    if (code === "account_revoked") {
      status("来源账户连接已撤销，请重新连接后重试。", true);
      return;
    }
    if (code === "connector_unavailable") {
      status("来源服务暂时不可用，请稍后重试。", true);
      return;
    }
    status("操作失败：" + code, true);
  };
  var rejectImprovement = async function () {
    var candidateId = meta("pi-candidate-id");
    var digest = meta("pi-candidate-digest");
    if (!candidateId || !digest) {
      status("候选信息不完整", true);
      return;
    }
    status("正在退回候选…");
    var response = await request(
      "/mobile/improvement/" + encodeURIComponent(candidateId) + "/reject",
      {
        method: "POST",
        body: JSON.stringify({
          expected_candidate_digest: digest,
          reason: "manual_reject"
        })
      }
    );
    var result = response.result || {};
    if (result.outcome === "rejected") {
      await refreshActionView("候选已退回；只记录负向决定，未批准或激活。");
    } else {
      await refreshActionView("未退回：" + (result.reason || "unknown"), true);
    }
  };
  var wire = function (id, handler, pendingLabel) {
    var element = document.getElementById(id);
    if (element !== null) {
      element.addEventListener("click", function () {
        (pendingLabel ? runWithProgress(element, pendingLabel, handler) : handler()).catch(function (error) {
          if (element.isConnected !== false) { actionError(error); }
        });
      });
    }
  };
  wire("pi-login", login);
  wire("pi-tailscale-login", tailscaleLogin);
  if (page === "login" && meta("pi-tailscale-login") === "auto") {
    tailscaleLogin().catch(actionError);
  }
  var wirePlanActions = function () {
    wire("pi-approve", approve, inlinePlan ? "正在批准…" : "");
    wire("pi-dispatch", dispatch);
    wire("pi-return", returnForRevision, "正在退回…");
    var dispatchButton = document.getElementById("pi-dispatch");
    if (page === "plan") {
      var draftState = meta("pi-draft-state");
      if (draftState === "stale" || draftState === "missing") {
        var approveButton = document.getElementById("pi-approve");
        if (approveButton !== null) { approveButton.disabled = true; }
        if (dispatchButton !== null) { dispatchButton.disabled = true; }
      } else if (dispatchButton !== null && !meta("pi-approval-id")) {
        dispatchButton.disabled = true;
      }
    } else if (page === "social-plan" || page === "course-submission-plan" || page === "message-plan") {
      if (dispatchButton !== null && meta("pi-dispatch-ready") !== "1") { dispatchButton.disabled = true; }
    }
  };
  var cloudDraftAction = document.getElementById("pi-cloud-draft-action");
  if (cloudDraftAction !== null) {
    wire("pi-cloud-draft-action", async function () {
      var action = cloudDraftAction.getAttribute("data-cmd");
      var input = {};
      if (action === "approve" || action === "dispatch") {
        input.expected_revision = Number(meta("pi-cloud-draft-revision"));
      }
      if (action === "dispatch") input.approval_id = meta("pi-cloud-draft-approval");
      await request(window.location.pathname.replace(/\/page$/, "") + "/" + action, {
        method: "POST",
        body: JSON.stringify(input)
      });
      var messages = {
        approve: "云草稿已批准，等待执行。",
        dispatch: "云草稿操作已提交，正在显示最新回执。",
        reconcile: "已查询云草稿的云端状态。"
      };
      await refreshActionView(messages[action] || "云草稿状态已更新。", false, "ledger");
    }, "正在处理…");
  }
  wire("pi-cloud-draft-prepare-delete", async function () {
    var result = await request(window.location.pathname.replace(/\/page$/, "") + "/prepare-delete", {
      method: "POST",
      body: "{}"
    });
    await openAgentView(result.href, "push", 0);
  }, "正在准备删除预览…");
  var wireReplySpeech = function () {
    var button = document.getElementById("pi-agent-read-aloud");
    var player = document.getElementById("pi-agent-speech-player");
    var feedback = document.getElementById("pi-agent-speech-status");
    if (!button || !player || !feedback) { return; }
    var path = button.getAttribute("data-speech-path");
    var controller, mediaUrl, nextPart, preparedPart;
    var note = function (text) {
      feedback.textContent = text;
      feedback.hidden = !text;
    };
    var stop = function () {
      controller?.abort();
      controller = undefined;
      nextPart = undefined;
      preparedPart = undefined;
      if (mediaUrl) {
        player.pause();
        player.removeAttribute("src");
        player.load();
        URL.revokeObjectURL(mediaUrl);
        mediaUrl = undefined;
      }
      player.hidden = true;
      button.textContent = "朗读答复";
      note("");
    };
    var loadPart = async function (part, signal) {
      try {
        var response = await fetch(path, {
          method: "POST", credentials: "same-origin", signal: signal,
          headers: { "content-type": "application/json", "x-pi-csrf": csrf },
          body: JSON.stringify({ part: part })
        });
        if (!response.ok) { return; }
        var next = response.headers.get(${JSON.stringify(MOBILE_SPEECH_NEXT_HEADER)});
        return { audio: await response.blob(), next: next === null ? undefined : Number(next) };
      } catch {
        return undefined;
      }
    };
    var playPart = async function (pending, playback) {
      var part = await pending;
      if (controller !== playback) { return; }
      if (!part) { stop(); note("暂时无法朗读，仍可阅读原答复。"); return; }
      nextPart = part.next;
      if (mediaUrl) { URL.revokeObjectURL(mediaUrl); }
      mediaUrl = URL.createObjectURL(part.audio);
      player.src = mediaUrl;
      player.hidden = false;
      note("");
      try { await player.play(); }
      catch (error) { if (controller === playback) { note("请点播放器开始播放。"); } }
    };
    button.addEventListener("click", function () {
      if (controller) { stop(); return; }
      controller = new AbortController();
      button.textContent = "停止朗读";
      note("正在准备朗读…");
      void playPart(loadPart(0, controller.signal), controller);
    });
    player.addEventListener("ended", function () {
      if (!controller) { return; }
      if (nextPart !== undefined) {
        var pending = preparedPart ?? loadPart(nextPart, controller.signal);
        preparedPart = undefined;
        nextPart = undefined;
        note("正在准备下一段…");
        void playPart(pending, controller);
      } else {
        controller = undefined;
        button.textContent = "重新朗读";
      }
    });
    player.addEventListener("playing", function () {
      note("");
      if (controller && nextPart !== undefined && preparedPart === undefined) {
        preparedPart = loadPart(nextPart, controller.signal);
      }
    });
    window.addEventListener("pagehide", stop);
    disposeReplySpeech = function () {
      stop();
      window.removeEventListener("pagehide", stop);
      disposeReplySpeech = undefined;
    };
  };
  var wireVoiceInput = function (renderFiles) {
    var button = document.getElementById("pi-agent-voice");
    var cancel = document.getElementById("pi-agent-voice-cancel");
    var input = document.getElementById("pi-agent-input");
    var send = document.getElementById("pi-agent-send");
    if (!button || !cancel || !input || !navigator.mediaDevices?.getUserMedia ||
        typeof window.MediaRecorder !== "function") { return; }
    var formats = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/wav": "wav" };
    var mime = Object.keys(formats).find(function (type) { return window.MediaRecorder.isTypeSupported(type); });
    if (!mime) { return; }
    var stream, recorder, recordedFile, upload, timer;
    var generation = 0;
    var releaseMic = function () {
      if (timer !== undefined) { window.clearTimeout(timer); timer = undefined; }
      stream?.getTracks().forEach(function (track) { track.stop(); });
      stream = undefined;
    };
    var reset = function () {
      generation += 1;
      upload?.abort();
      upload = undefined;
      if (recorder?.state === "recording") { recorder.stop(); }
      recorder = undefined;
      recordedFile = undefined;
      releaseMic();
      button.disabled = false;
      button.textContent = "录音";
      cancel.hidden = true;
    };
    var dispose = function () {
      reset();
      window.removeEventListener("pagehide", reset);
      disposeVoiceInput = undefined;
      voiceInputBusy = undefined;
    };
    disposeVoiceInput = dispose;
    voiceInputBusy = function () { return !cancel.hidden && (!recordedFile || Boolean(upload)); };
    window.addEventListener("pagehide", reset);
    var transcribe = async function () {
      var attempt = generation;
      var file = recordedFile;
      upload = new AbortController();
      button.disabled = true;
      button.textContent = "正在转写…";
      status("正在本机转写录音…");
      try {
        var result = await request(${JSON.stringify(MOBILE_VOICE_TRANSCRIPTION_PATH)}, {
          method: "POST", headers: { "content-type": file.type }, body: file, signal: upload.signal
        });
        if (attempt !== generation) { return; }
        if (typeof result?.text !== "string" || !result.text.trim()) {
          reset();
          status("没有识别到语音，请重新录制。", true);
          return;
        }
        var combined = input.value.trim() ? input.value + "\n" + result.text : result.text;
        input.value = combined.slice(0, input.maxLength);
        var files = agentAttachments.files.concat(file);
        var issue = agentAttachmentIssue(files, false);
        if (!issue) {
          clearAgentAttachmentReuse();
          agentAttachments.files = files;
          renderFiles?.();
        }
        reset();
        status(result.truncated || combined.length > input.maxLength
          ? "输入框已满，转写文字只填入了可容纳的部分。"
          : issue ? "文字已填入。" + issue : "文字已填入，可编辑后发送。");
      } catch (error) {
        if (attempt !== generation) { return; }
        upload = undefined;
        button.disabled = false;
        button.textContent = "重试转写";
        status("转写暂未完成，可以重试或取消。", true);
      }
    };
    button.hidden = false;
    cancel.addEventListener("click", function () { reset(); status("已取消录音"); });
    button.addEventListener("click", async function () {
      if (button.disabled || send?.disabled) { return; }
      if (recorder?.state === "recording") { button.disabled = true; recorder.stop(); return; }
      if (recordedFile) { await transcribe(); return; }
      var attempt = ++generation;
      cancel.hidden = false;
      button.disabled = true;
      button.textContent = "等待麦克风…";
      try {
        var granted = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (attempt !== generation) { granted.getTracks().forEach(function (track) { track.stop(); }); return; }
        stream = granted;
        recorder = new window.MediaRecorder(stream, { mimeType: mime });
        var take = recorder;
        var chunks = [];
        take.addEventListener("dataavailable", function (event) { if (event.data.size) chunks.push(event.data); });
        take.addEventListener("error", function () {
          if (attempt === generation) { reset(); status("无法录音，请重试。", true); }
        });
        take.addEventListener("stop", function () {
          if (attempt !== generation) { return; }
          releaseMic();
          recorder = undefined;
          var type = (take.mimeType || mime).split(";")[0];
          recordedFile = new File(chunks, "录音." + formats[type], { type: type });
          if (!formats[type] || recordedFile.size === 0 || recordedFile.size > MAX_AGENT_FILE_BYTES) {
            reset();
            status("未得到可转写的录音，请重新录制。", true);
            return;
          }
          void transcribe();
        });
        take.start();
        timer = window.setTimeout(function () {
          if (take.state === "recording") { button.disabled = true; take.stop(); }
        }, ${MOBILE_VOICE_DURATION_MS});
        button.textContent = "结束录音";
        button.disabled = false;
        status("正在录音");
      } catch (error) {
        if (attempt === generation) { reset(); status("无法使用麦克风，请检查浏览器权限。", true); }
      }
    });
  };
  var wireAgentPage = function () {
    restoreComposeDraft();
    wire("pi-agent-send", sendAgentRequest, "正在发送…");
    void restoreAgentAcceptance();
    wireAgentSubmitShortcut("pi-agent-input", "pi-agent-send");
    var renderImages = wireAgentAttachmentPicker("images", "pi-agent-images", "pi-agent-image-preview");
    var renderFiles = wireAgentAttachmentPicker("files", "pi-agent-files", "pi-agent-file-preview");
    wireVoiceInput(renderFiles);
    wireReplySpeech();
    if (renderImages || renderFiles) { restoreAgentUploadDraft(renderImages, renderFiles); }
    wireAgentModelSettings("compose");
    watchComposeModels();
    wireAgentModelSettings("active");
    wire("pi-agent-active-settings-apply", applyAgentModelSettings, "正在应用…");
    wire("pi-agent-supplement-send", supplementAgentRequest, "正在发送引导…");
    wireAgentSubmitShortcut("pi-agent-supplement", "pi-agent-supplement-send");
    wire("pi-agent-clear-queue", clearQueuedInput, "正在撤回…");
    wire("pi-agent-stop", stopAgentRequest, "正在停止…");
    wire("pi-agent-forget", forgetAgentRequest, "正在清除…");
    wire("pi-agent-compact", compactAgentContext, "正在整理…");
    wire("pi-proposal-approve", approveProposal, "正在处理…");
    wire("pi-proposal-snooze", function () { return saveProposalDecision("snooze"); }, "正在保存…");
    wire("pi-proposal-dismiss", function () { return saveProposalDecision("dismiss"); }, "正在保存…");
    wire("pi-proposal-revise", reviseProposal, "正在处理…");
    var revisionProgress = document.getElementById("pi-proposal-revision-progress");
    var revisionButton = document.getElementById("pi-proposal-revise");
    if (revisionButton !== null && revisionProgress?.getAttribute("data-resume-revision") === "true") {
      watchProposalRevision(revisionButton, false);
    }
    wire("pi-proposals-watch-toggle", toggleProactiveWatch, "正在保存…");
    wireAgentSubmitShortcut("pi-proposal-feedback", "pi-proposal-revise");
    wireTextContinuation();
    wireMarkdownContinuation();
    watchAgentRequest();
  };
  var approveImprovement = async function () {
    var candidateId = meta("pi-candidate-id");
    var digest = meta("pi-candidate-digest");
    if (!candidateId || !digest) {
      status("候选信息不完整", true);
      return;
    }
    status("正在批准候选…");
    var response = await request(
      "/mobile/improvement/" + encodeURIComponent(candidateId) + "/approve",
      {
        method: "POST",
        body: JSON.stringify({ expected_candidate_digest: digest })
      }
    );
    var result = response.result || {};
    if (result.outcome === "approved") {
      await refreshActionView("已签发审查批准；未激活、未部署，到期需重新审查。");
    } else {
      await refreshActionView("未批准：" + (result.reason || "unknown"), true);
    }
  };

  var wireLedgerButtons = function (root, selector, label, action) {
    nodeArray(root.querySelectorAll(selector)).forEach(function (button) {
      button.addEventListener("click", function () {
        runWithProgress(button, label, function () { return action(button); }).catch(function (error) {
          if (button.isConnected !== false) { actionError(error); }
        });
      });
    });
  };
  var wireReconcileButtons = function (root) {
    wireLedgerButtons(root, "button[data-reconcile]", "正在核验…", reconcile);
  };
  var wireRecordPage = function () {
    wire("pi-draft-save", reviseDraft);
    wire("pi-draft-bind", bindCommitment);
    wire("pi-inbox-triage", triageInbox, "正在整理…");
    wire("pi-inbox-confirm", confirmInboxCommitment, "正在确认…");
    wire("pi-fact-confirm", confirmFactCandidate, "正在确认…");
    wire("pi-fact-reject", rejectFactCandidate, "正在忽略…");
    wire("pi-fact-stop-use", function () { return submitFact("stop-use"); }, "正在停止使用…");
  };
  var wireDocumentPage = function () {
    wire("pi-document-read", readCloudDocument, "正在读取…");
    wire("pi-document-add", addCloudDocumentToInbox, "正在加入…");
    var input = document.getElementById("pi-document-url");
    if (input !== null) {
      input.addEventListener("input", clearDocumentPreview);
    }
  };
  var wireConversationPage = function () {
    wire("pi-conversation-read", function () {
      return readConversationPage(undefined, true);
    }, "正在读取…");
    wire("pi-conversation-reload", loadConversations, "正在刷新…");
    wire("pi-conversation-more", function () {
      return readConversationPage(
        activeConversation && activeConversation.next_cursor,
        false
      );
    }, "正在读取…");
    var select = document.getElementById("pi-conversation-id");
    if (select !== null) {
      setConversationRange(168);
      select.addEventListener("change", clearConversationPreview);
    }
    var start = document.getElementById("pi-conversation-start");
    if (start !== null) {
      start.addEventListener("change", clearConversationPreview);
    }
    var end = document.getElementById("pi-conversation-end");
    if (end !== null) {
      end.addEventListener("change", clearConversationPreview);
    }
    var ranges = document.querySelectorAll("[data-conversation-hours]");
    for (var rangeIndex = 0; rangeIndex < ranges.length; rangeIndex += 1) {
      ranges[rangeIndex].addEventListener("click", function (event) {
        var hours = Number(event.currentTarget.getAttribute("data-conversation-hours"));
        if (Number.isFinite(hours) && hours > 0) {
          setConversationRange(hours);
          clearConversationPreview();
        }
      });
    }
    if (page === "conversations") {
      loadConversations().catch(actionError);
    }
  };
  var wireImprovementPage = function () {
    wire("pi-improvement-reject", rejectImprovement);
    wire("pi-improvement-approve", approveImprovement);
  };
  var wireWorkspaceView = function (root) {
    if (page === "agent") { wireAgentPage(); wireDelegationCards(root); }
    wire("pi-logout", logout, "正在退出…");
    wirePlanActions();
    wireRecordPage();
    wireDocumentPage();
    wireConversationPage();
    wireImprovementPage();
    wireReconcileButtons(root);
    wireLedgerButtons(root, "button[data-retry-notification]", "正在重发…", retryNotification);
  };
  wireWorkspaceView(document);
  wireAgentNavigation();
})();`;

/**
 * NEXT-01 切片 6：脚本完整性与缓存校验。
 *
 * 摘要直接由脚本文本计算，不单独配置；修改脚本即改变摘要。
 * - `MOBILE_APP_SCRIPT_SRI` 写入页面 `<script integrity>`，陈旧或被篡改的
 *   副本会被浏览器拒绝执行；
 * - `MOBILE_APP_SCRIPT_ETAG` 用于 `If-None-Match` 回源校验，命中返回 304；
 * - `MOBILE_APP_CACHE_CONTROL` 允许客户端保存但每次使用前必须回源，
 *   页面与 JSON 仍保持 `no-store`。
 *
 * 脚本是公开静态资源，摘要与 ETag 不含账户数据。
 */
const APP_SCRIPT_SHA256 = createHash("sha256")
  .update(MOBILE_APP_SCRIPT, "utf8")
  .digest("base64");
export const MOBILE_APP_SCRIPT_SRI = `sha256-${APP_SCRIPT_SHA256}`;
export const MOBILE_APP_SCRIPT_ETAG = `"${MOBILE_APP_SCRIPT_SRI}"`;
export const MOBILE_APP_CACHE_CONTROL = "no-cache";
