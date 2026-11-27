/** 手机主屏入口共用的应用元数据；图标与清单都由现有同源 HTTP 宿主提供。 */

export const MOBILE_WEB_APP_NAME = "Pi 工作台";
export const MOBILE_WEB_APP_MANIFEST_PATH = "/mobile/manifest.webmanifest";
export const MOBILE_WEB_APP_ICON_PATH = "/mobile/app-icon.svg";
export const MOBILE_WEB_APP_THEME_COLOR = "#6D3455";

export const MOBILE_WEB_APP_MANIFEST = Object.freeze({
  id: "/mobile",
  name: MOBILE_WEB_APP_NAME,
  short_name: MOBILE_WEB_APP_NAME,
  description: "处理待办，与 Pi 对话，并查看执行结果。",
  lang: "zh-CN",
  start_url: "/mobile",
  scope: "/mobile/",
  display: "standalone",
  orientation: "portrait-primary",
  background_color: "#F6F3F0",
  theme_color: MOBILE_WEB_APP_THEME_COLOR,
  icons: [
    {
      src: MOBILE_WEB_APP_ICON_PATH,
      sizes: "any",
      type: "image/svg+xml",
      purpose: "any maskable",
    },
  ],
  shortcuts: [
    {
      name: "新对话",
      short_name: "新对话",
      url: "/mobile/agent/page",
    },
  ],
});

export const MOBILE_WEB_APP_MANIFEST_JSON = JSON.stringify(MOBILE_WEB_APP_MANIFEST);

/** 简单图形只表达产品身份，不依赖外部字体、脚本或图片资源。 */
export const MOBILE_WEB_APP_ICON_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">',
  '<rect width="512" height="512" rx="116" fill="#6D3455"/>',
  '<path d="M128 112h256c26.5 0 48 21.5 48 48v160c0 26.5-21.5 48-48 48H272l-80 68v-68h-64c-26.5 0-48-21.5-48-48V160c0-26.5 21.5-48 48-48z" fill="#FFFEFC"/>',
  '<circle cx="232" cy="188" r="23" fill="#6D3455"/>',
  '<rect x="207" y="232" width="50" height="105" rx="25" fill="#6D3455"/>',
  '<circle cx="312" cy="284" r="20" fill="#A7C8B4"/>',
  "</svg>",
].join("");

export const MOBILE_WEB_APP_HEAD_TAGS = [
  `<meta name="theme-color" content="${MOBILE_WEB_APP_THEME_COLOR}">`,
  `<meta name="application-name" content="${MOBILE_WEB_APP_NAME}">`,
  '<meta name="mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  `<meta name="apple-mobile-web-app-title" content="${MOBILE_WEB_APP_NAME}">`,
  '<meta name="apple-mobile-web-app-status-bar-style" content="default">',
  `<link rel="manifest" href="${MOBILE_WEB_APP_MANIFEST_PATH}">`,
  `<link rel="icon" href="${MOBILE_WEB_APP_ICON_PATH}" type="image/svg+xml">`,
].join("\n");
