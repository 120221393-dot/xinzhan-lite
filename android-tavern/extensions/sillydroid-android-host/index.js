import { Popup, POPUP_TYPE } from '../../../popup.js';
import { extension_settings } from '../../../extensions.js';
import { eventSource, event_types, saveSettingsDebounced, setActiveGroup } from '../../../../script.js';
// openGroupById 是上游 group-chats.js 导出的「选中并打开群聊」入口；
// getContext() 只暴露 groups/groupId/openGroupChat，后者仅切换已选中群的聊天文件，不能用来选群。
import { openGroupById } from '../../../group-chats.js';

const extensionName = 'sillydroid-android-host';
const extensionFolderPath = `scripts/extensions/third-party/${extensionName}`;
const settingsPanelId = 'sillydroid_android_host_settings_panel';
const themeStylesheetId = 'sillydroid_android_host_theme_stylesheet';
const themeNativeObserverId = 'sillydroidThemeBound';
const startupThemeStateKey = 'sillydroidAndroidHostStartupThemeState';
// 主题 CSS URL 版本用于破坏 WebView/浏览器缓存；修改内置主题样式时必须同步 bump，避免继续使用旧 glass.css。
const themeStylesheetVersion = '1.0.30';
const worldInfoSelect2ObserverId = 'sillydroidWorldInfoSelect2Observed';
const popupTitle = '安卓宿主';
const webViewSafeAutoMajorVersion = 121;
const huaweiWebViewSafeAutoMajorVersion = 120;
const defaultTavernSystemBarColor = '#141414';
const oldDefaultThemeAccentColor = '#2f7dff';
const oldDefaultThemeSecondaryColor = '#24d6b5';

const themeChoices = [
    { value: 'default', label: '默认' },
    { value: 'glass', label: '毛玻璃' },
];

const themeModeChoices = [
    { value: 'auto', label: '自动' },
    { value: 'light', label: '浅色' },
    { value: 'dark', label: '深色' },
];

const themePerformanceChoices = [
    { value: 'auto', label: '自动' },
    { value: 'simple', label: '简约' },
    { value: 'quality', label: '高质量' },
];

const defaultSettings = {
    enableNotification: false,
    enableSoundNotification: false,
    compactChatLayout: false,
    unifyAndroidMultipleSelect: false,
    // Lite 外壳 UI（Tavo 风格首页/底部导航/更多页）默认开启；关掉即经典界面。
    liteShellEnabled: true,
    // 侧边导航栏默认展开、对齐左下角；箭头折叠按钮固定一个位置，只翻方向。
    liteShellNavCollapsed: false,
    theme: 'default',
    themeMode: 'auto',
    themePerformanceMode: 'auto',
    themeAccentColor: '#6f8fbf',
    themeSecondaryColor: '#8fb8a7',
};

const themeAccentColorPresets = [
    { label: '雾蓝', color: '#6f8fbf' },
    { label: '霁青', color: '#5f92a3' },
    { label: '暮蓝', color: '#6687b8' },
    { label: '松绿', color: '#6f9a86' },
    { label: '月影', color: '#8587a5' },
    { label: '岩茶', color: '#8b8174' },
];

const themeSecondaryColorPresets = [
    { label: '薄荷', color: '#8fb8a7' },
    { label: '鼠尾草', color: '#a8a075' },
    { label: '雾玫', color: '#b08f8b' },
    { label: '茶绿', color: '#799985' },
    { label: '沙金', color: '#b4a16f' },
    { label: '灰蓝', color: '#879cac' },
];

const themeStylesheets = {
    glass: `${extensionFolderPath}/themes/glass.css?v=${themeStylesheetVersion}`,
};

const themeOptions = new Set(themeChoices.map(choice => choice.value));
const themeModeOptions = new Set(themeModeChoices.map(choice => choice.value));
const themePerformanceOptions = new Set(themePerformanceChoices.map(choice => choice.value));
const themeColorPattern = /^#[\da-f]{6}$/i;

let messageAlertHandler = null;
// 生成状态：传给宿主，让后台悬浮球显示「思考中/输出中」等短状态。
let generationStatus = 'idle';
let generationStatusHandlersBound = false;
let generationStatusResetTimer = null;
let androidMultipleSelect2RestoreTimer = null;
const androidMultipleSelect2NoKeyboardBoundSelects = new WeakSet();

function normalizeTheme(value) {
    return themeOptions.has(value) ? value : defaultSettings.theme;
}

function normalizeThemeMode(value) {
    return themeModeOptions.has(value) ? value : defaultSettings.themeMode;
}

function normalizeThemePerformanceMode(value) {
    return themePerformanceOptions.has(value) ? value : defaultSettings.themePerformanceMode;
}

function normalizeThemeColor(value, defaultColor) {
    const color = String(value || '').trim();
    if (themeColorPattern.test(color)) {
        return color.toLowerCase();
    }

    return defaultColor;
}

function getExtensionSettings() {
    extension_settings[extensionName] = extension_settings[extensionName] || {};
    const settings = extension_settings[extensionName];

    for (const [key, value] of Object.entries(defaultSettings)) {
        if (settings[key] === undefined) {
            settings[key] = value;
        }
    }

    if (settings.themeAccentColor === '#e18a24' || settings.themeAccentColor === oldDefaultThemeAccentColor) {
        settings.themeAccentColor = defaultSettings.themeAccentColor;
    }

    if (settings.themeSecondaryColor === oldDefaultThemeSecondaryColor) {
        settings.themeSecondaryColor = defaultSettings.themeSecondaryColor;
    }

    settings.theme = normalizeTheme(settings.theme);
    settings.themeMode = normalizeThemeMode(settings.themeMode);
    settings.themePerformanceMode = normalizeThemePerformanceMode(settings.themePerformanceMode);
    settings.themeAccentColor = normalizeThemeColor(settings.themeAccentColor, defaultSettings.themeAccentColor);
    settings.themeSecondaryColor = normalizeThemeColor(settings.themeSecondaryColor, defaultSettings.themeSecondaryColor);
    settings.compactChatLayout = settings.compactChatLayout === true;
    settings.unifyAndroidMultipleSelect = settings.unifyAndroidMultipleSelect === true;
    settings.liteShellEnabled = settings.liteShellEnabled !== false;
    settings.liteShellNavCollapsed = settings.liteShellNavCollapsed === true;
    return settings;
}

function saveExtensionSetting(key, value) {
    const settings = getExtensionSettings();
    settings[key] = value;
    saveSettingsDebounced();
}

function getBridge() {
    const bridge = globalThis.SillyDroidAndroidHostBridge;
    if (!bridge || typeof bridge.getHostVersionInfo !== 'function') {
        return null;
    }

    return bridge;
}

function resolveHostManagedSwitchState(hostInfo = getHostVersionInfo()) {
    return {
        // 悬浮球和下拉刷新都由 Android 宿主偏好持久化；扩展面板首屏必须读宿主真实值，不能退回本地默认值。
        floatingBubbleEnabled: hostInfo?.floatingLogBubbleEnabled === true,
        pullRefreshEnabled: hostInfo?.webViewPullRefreshEnabled === true,
    };
}

function resolveHostPanelCapabilities(hostInfo = getHostVersionInfo()) {
    const bridge = getBridge();
    const notificationBridge = getNativeNotificationBridge();
    return {
        showVersionSummary: Boolean(hostInfo),
        canOpenSettings: Boolean(bridge && typeof bridge.openSettings === 'function'),
        canOpenCurrentPageInBrowser: Boolean(bridge && typeof bridge.openCurrentPageInBrowser === 'function'),
        canReloadTavern: Boolean(bridge && typeof bridge.reloadTavern === 'function'),
        canToggleFloatingBubble: Boolean(bridge && typeof bridge.setFloatingLogsBubbleEnabled === 'function'),
        canTogglePullRefresh: Boolean(bridge && typeof bridge.setWebViewPullRefreshEnabled === 'function'),
        showNotificationSection: Boolean(notificationBridge),
    };
}

function setElementHidden(element, hidden) {
    if (element instanceof HTMLElement) {
        element.toggleAttribute('hidden', hidden);
    }
}

function isAndroidTouchEnvironment() {
    return Boolean(getBridge()) || (/Android/i.test(navigator.userAgent || '') && navigator.maxTouchPoints > 0);
}

function hexToRgb(color) {
    const normalizedColor = normalizeThemeColor(color, '#000000').slice(1);
    return {
        r: parseInt(normalizedColor.slice(0, 2), 16),
        g: parseInt(normalizedColor.slice(2, 4), 16),
        b: parseInt(normalizedColor.slice(4, 6), 16),
    };
}

function rgbToHex({ r, g, b }) {
    const toHex = value => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function hexToHsl(color) {
    const { r, g, b } = hexToRgb(color);
    const red = r / 255;
    const green = g / 255;
    const blue = b / 255;
    const max = Math.max(red, green, blue);
    const min = Math.min(red, green, blue);
    const lightness = (max + min) / 2;

    if (max === min) {
        return { h: 0, s: 0, l: Math.round(lightness * 100) };
    }

    const delta = max - min;
    const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    let hue = 0;

    if (max === red) {
        hue = (green - blue) / delta + (green < blue ? 6 : 0);
    } else if (max === green) {
        hue = (blue - red) / delta + 2;
    } else {
        hue = (red - green) / delta + 4;
    }

    return {
        h: Math.round(hue * 60),
        s: Math.round(saturation * 100),
        l: Math.round(lightness * 100),
    };
}

function hslToHex({ h, s, l }) {
    const hue = (((Number(h) || 0) % 360) + 360) % 360;
    const saturation = Math.max(0, Math.min(100, Number(s) || 0)) / 100;
    const lightness = Math.max(0, Math.min(100, Number(l) || 0)) / 100;
    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const hueSection = hue / 60;
    const x = chroma * (1 - Math.abs((hueSection % 2) - 1));
    const match = lightness - chroma / 2;
    let red = 0;
    let green = 0;
    let blue = 0;

    if (hueSection < 1) {
        red = chroma;
        green = x;
    } else if (hueSection < 2) {
        red = x;
        green = chroma;
    } else if (hueSection < 3) {
        green = chroma;
        blue = x;
    } else if (hueSection < 4) {
        green = x;
        blue = chroma;
    } else if (hueSection < 5) {
        red = x;
        blue = chroma;
    } else {
        red = chroma;
        blue = x;
    }

    return rgbToHex({
        r: (red + match) * 255,
        g: (green + match) * 255,
        b: (blue + match) * 255,
    });
}

function formatHslChannelValue(channel, value) {
    const normalizedValue = Number.parseInt(value, 10) || 0;
    return channel === 'h' ? `${normalizedValue}°` : `${normalizedValue}%`;
}

function setImportantColorBackground(element, color) {
    if (!(element instanceof HTMLElement)) {
        return;
    }

    // 色块展示的是用户可选颜色本身，必须高于全局 button 主题规则，避免被玻璃按钮底色覆盖成空心圆。
    element.style.setProperty('background', color, 'important');
    element.style.setProperty('background-color', color, 'important');
}

function stopThemeColorPanelEvent(event) {
    event.stopPropagation();
}

function bindThemeColorPanelIsolation(panel) {
    if (!(panel instanceof HTMLElement) || panel.dataset.sillydroidEventIsolated) {
        return;
    }

    panel.dataset.sillydroidEventIsolated = 'true';
    ['pointerdown', 'mousedown', 'touchstart', 'click'].forEach(eventName => {
        // 色板浮层会提升到扩展设置容器顶层；必须隔离点击事件，避免酒馆把它当作菜单外点击而收起扩展管理。
        panel.addEventListener(eventName, stopThemeColorPanelEvent);
    });
}

function rgbaColor(r, g, b, a = 1) {
    return { r, g, b, a };
}

function hexToRgba(color, alpha = 1) {
    return {
        ...hexToRgb(color),
        a: alpha,
    };
}

function mixRgbaColors(firstColor, firstWeight, secondColor, secondWeight = 1 - firstWeight) {
    const totalWeight = firstWeight + secondWeight;
    if (totalWeight <= 0) {
        return rgbaColor(0, 0, 0, 0);
    }

    const firstRatio = firstWeight / totalWeight;
    const secondRatio = secondWeight / totalWeight;
    const alpha = firstColor.a * firstRatio + secondColor.a * secondRatio;
    if (alpha <= 0) {
        return rgbaColor(0, 0, 0, 0);
    }

    return {
        r: (firstColor.r * firstColor.a * firstRatio + secondColor.r * secondColor.a * secondRatio) / alpha,
        g: (firstColor.g * firstColor.a * firstRatio + secondColor.g * secondColor.a * secondRatio) / alpha,
        b: (firstColor.b * firstColor.a * firstRatio + secondColor.b * secondColor.a * secondRatio) / alpha,
        a: alpha,
    };
}

function compositeRgbaOver(foregroundColor, backgroundColor) {
    const alpha = foregroundColor.a + backgroundColor.a * (1 - foregroundColor.a);
    if (alpha <= 0) {
        return rgbaColor(0, 0, 0, 0);
    }

    return {
        r: (foregroundColor.r * foregroundColor.a + backgroundColor.r * backgroundColor.a * (1 - foregroundColor.a)) / alpha,
        g: (foregroundColor.g * foregroundColor.a + backgroundColor.g * backgroundColor.a * (1 - foregroundColor.a)) / alpha,
        b: (foregroundColor.b * foregroundColor.a + backgroundColor.b * backgroundColor.a * (1 - foregroundColor.a)) / alpha,
        a: alpha,
    };
}

function rgbaToHex(color) {
    return rgbToHex(color);
}

function resolveGlassTintColors(primaryColor, secondaryColor, isLightMode, isQualityMode) {
    if (isLightMode) {
        const baseTint = rgbaColor(255, 255, 255, 0.1);
        return {
            primaryTint: mixRgbaColors(primaryColor, isQualityMode ? 0.08 : 0.16, baseTint),
            secondaryTint: mixRgbaColors(secondaryColor, isQualityMode ? 0.07 : 0.14, baseTint),
        };
    }

    if (isQualityMode) {
        const baseTint = rgbaColor(0, 0, 0, 0.1);
        return {
            primaryTint: mixRgbaColors(primaryColor, 0.07, baseTint),
            secondaryTint: mixRgbaColors(secondaryColor, 0.06, baseTint),
        };
    }

    return {
        primaryTint: mixRgbaColors(primaryColor, 0.18, rgbaColor(23, 30, 33, 0.58)),
        secondaryTint: mixRgbaColors(secondaryColor, 0.16, rgbaColor(23, 30, 33, 0.6)),
    };
}

function resolveGlassPanelGradientColor(samplePosition, primaryColor, secondaryColor, tintColors, isLightMode, isQualityMode) {
    const transparentColor = rgbaColor(0, 0, 0, 0);
    if (isLightMode && isQualityMode) {
        return samplePosition === 'top'
            ? mixRgbaColors(tintColors.primaryTint, 0.62, transparentColor)
            : mixRgbaColors(tintColors.secondaryTint, 0.54, transparentColor);
    }

    if (isLightMode) {
        return samplePosition === 'top'
            ? mixRgbaColors(primaryColor, 0.1, rgbaColor(255, 255, 255, 0.54))
            : mixRgbaColors(secondaryColor, 0.08, rgbaColor(255, 255, 255, 0.5));
    }

    if (isQualityMode) {
        return samplePosition === 'top'
            ? mixRgbaColors(tintColors.primaryTint, 0.68, transparentColor)
            : mixRgbaColors(tintColors.secondaryTint, 0.58, transparentColor);
    }

    const panelColor = mixRgbaColors(tintColors.primaryTint, 0.24, rgbaColor(2, 4, 8, 0.5));
    const strongPanelColor = mixRgbaColors(tintColors.secondaryTint, 0.28, rgbaColor(2, 4, 8, 0.62));
    return samplePosition === 'top'
        ? mixRgbaColors(tintColors.primaryTint, 0.18, panelColor)
        : mixRgbaColors(tintColors.secondaryTint, 0.14, strongPanelColor);
}

function resolveGlassSurfaceOverlayColor(samplePosition, primaryColor, secondaryColor, isLightMode, isQualityMode) {
    const transparentColor = rgbaColor(0, 0, 0, 0);
    if (isLightMode && isQualityMode) {
        return transparentColor;
    }

    if (isLightMode) {
        return samplePosition === 'top'
            ? mixRgbaColors(primaryColor, 0.08, transparentColor)
            : mixRgbaColors(secondaryColor, 0.05, transparentColor);
    }

    if (isQualityMode && samplePosition === 'top') {
        return mixRgbaColors(primaryColor, 0.05, transparentColor);
    }

    return transparentColor;
}

function resolveGlassPanelMixColor(samplePosition, primaryColor, secondaryColor, isLightMode) {
    const panelMixColor = isLightMode
        ? rgbaColor(255, 255, 255, 0.5)
        : rgbaColor(0, 0, 0, 0.5);
    return samplePosition === 'top'
        ? mixRgbaColors(primaryColor, 0.08, panelMixColor)
        : mixRgbaColors(secondaryColor, 0.06, panelMixColor);
}

function compositeGlassPanelSample(backgroundColor, samplePosition, primaryColor, secondaryColor, isLightMode, isQualityMode) {
    const tintColors = resolveGlassTintColors(primaryColor, secondaryColor, isLightMode, isQualityMode);
    let resolvedColor = compositeRgbaOver(
        resolveGlassPanelGradientColor(samplePosition, primaryColor, secondaryColor, tintColors, isLightMode, isQualityMode),
        backgroundColor
    );
    resolvedColor = compositeRgbaOver(
        resolveGlassSurfaceOverlayColor(samplePosition, primaryColor, secondaryColor, isLightMode, isQualityMode),
        resolvedColor
    );
    return compositeRgbaOver(
        resolveGlassPanelMixColor(samplePosition, primaryColor, secondaryColor, isLightMode),
        resolvedColor
    );
}

function resolveGlassNativeSystemBarColor(settings, resolvedMode, effectivePerformanceMode, samplePosition) {
    const isLightMode = resolvedMode === 'light';
    const isQualityMode = effectivePerformanceMode === 'quality';
    const primaryColor = hexToRgba(settings.themeAccentColor);
    const secondaryColor = hexToRgba(settings.themeSecondaryColor);
    const backgroundColor = hexToRgba(samplePosition === 'top'
        ? (isLightMode ? '#f6fcff' : '#050911')
        : (isLightMode ? '#f0faff' : '#060a12'));

    // 原生系统栏不能直接显示 CSS 半透明渐变；这里按 glass.css 的 panel-highlight + panel-on-shell
    // 层级把顶部/底部各采样一次，生成和顶部菜单、底部输入栏接近的实色。
    return rgbaToHex(compositeGlassPanelSample(
        compositeGlassPanelSample(backgroundColor, samplePosition, primaryColor, secondaryColor, isLightMode, isQualityMode),
        samplePosition,
        primaryColor,
        secondaryColor,
        isLightMode,
        isQualityMode
    ));
}

function resolveNativeSystemBarColors(settings, resolvedMode, effectivePerformanceMode = 'quality') {
    if (settings.theme === 'default') {
        // 默认主题固定使用酒馆 Dark Lite 主背景灰，关闭宿主主题时避免残留上一套 glass 主题色。
        return {
            statusBarColor: defaultTavernSystemBarColor,
            navigationBarColor: defaultTavernSystemBarColor,
        };
    }

    return {
        statusBarColor: resolveGlassNativeSystemBarColor(settings, resolvedMode, effectivePerformanceMode, 'top'),
        navigationBarColor: resolveGlassNativeSystemBarColor(settings, resolvedMode, effectivePerformanceMode, 'bottom'),
    };
}

function buildThemeRuntimeState(settings = getExtensionSettings(), resolvedMode = resolveThemeMode(settings.themeMode), hostInfo = getHostVersionInfo()) {
    const performanceProfile = resolveThemePerformanceProfile(settings, hostInfo);
    const systemBarColors = resolveNativeSystemBarColors(settings, resolvedMode, performanceProfile.effectiveMode);
    return {
        theme: settings.theme,
        mode: settings.themeMode,
        performanceMode: settings.themePerformanceMode,
        effectivePerformanceMode: performanceProfile.effectiveMode,
        performanceReason: performanceProfile.reason,
        resolvedMode,
        primary: settings.themeAccentColor,
        secondary: settings.themeSecondaryColor,
        systemBarColors,
        webViewMajor: performanceProfile.webViewMajor || 0,
        browserEngine: performanceProfile.browserEngine || '',
        browserCoreName: performanceProfile.browserCoreName || '',
        browserCoreMajor: performanceProfile.browserCoreMajor || 0,
    };
}

function persistStartupThemeState(themeState) {
    try {
        if (!themeState || themeState.theme === 'default') {
            localStorage.removeItem(startupThemeStateKey);
            sessionStorage.removeItem(startupThemeStateKey);
            return;
        }

        // 开屏 mini CSS、正式主题 CSS 和原生系统栏共用同一份运行态快照，避免改主题色时漏同步扩展加载前首屏。
        const serializedState = JSON.stringify(themeState);
        localStorage.setItem(startupThemeStateKey, serializedState);
        sessionStorage.setItem(startupThemeStateKey, serializedState);
    } catch (error) {
        console.warn('安卓宿主：保存开屏主题快照失败', error);
    }
}

function applyThemeCustomProperties(themeState) {
    const html = document.documentElement;
    html.style.setProperty('--sillydroid-theme-primary', themeState.primary);
    html.style.setProperty('--sillydroid-theme-accent', themeState.primary);
    html.style.setProperty('--sillydroid-theme-secondary', themeState.secondary);
}

function applyThemeDataset(themeState) {
    const html = document.documentElement;
    html.dataset.sillydroidTheme = themeState.theme;
    html.dataset.sillydroidThemeMode = themeState.mode;
    html.dataset.sillydroidThemeResolvedMode = themeState.resolvedMode;
    html.dataset.sillydroidThemePerformance = themeState.performanceMode;
    html.dataset.sillydroidThemeEffectivePerformance = themeState.effectivePerformanceMode;
    html.dataset.sillydroidThemePerformanceReason = themeState.performanceReason;
    if (themeState.webViewMajor) {
        html.dataset.sillydroidWebviewMajor = String(themeState.webViewMajor);
    } else {
        delete html.dataset.sillydroidWebviewMajor;
        delete html.dataset.sillydroidBrowserEngine;
        delete html.dataset.sillydroidBrowserCore;
        delete html.dataset.sillydroidBrowserCoreMajor;
    }
    if (themeState.browserEngine) {
        html.dataset.sillydroidBrowserEngine = String(themeState.browserEngine).toLowerCase();
    } else {
        delete html.dataset.sillydroidBrowserEngine;
    }
    if (themeState.browserCoreName) {
        html.dataset.sillydroidBrowserCore = String(themeState.browserCoreName).toLowerCase();
    } else {
        delete html.dataset.sillydroidBrowserCore;
    }
    if (themeState.browserCoreMajor) {
        html.dataset.sillydroidBrowserCoreMajor = String(themeState.browserCoreMajor);
    } else {
        delete html.dataset.sillydroidBrowserCoreMajor;
    }
}

function syncNativeSystemBarsFromThemeState(themeState) {
    const bridge = getBridge();
    if (!bridge || (
        typeof bridge.setSystemBarsBackgroundColors !== 'function'
        && typeof bridge.setSystemBarsBackgroundColor !== 'function'
    )) {
        return;
    }

    const systemBarColors = themeState?.systemBarColors;
    if (!systemBarColors?.statusBarColor || !systemBarColors?.navigationBarColor) {
        return;
    }

    if (typeof bridge.setSystemBarsBackgroundColors === 'function') {
        bridge.setSystemBarsBackgroundColors(systemBarColors.statusBarColor, systemBarColors.navigationBarColor);
        return;
    }

    if (typeof bridge.setSystemBarsBackgroundColor === 'function') {
        bridge.setSystemBarsBackgroundColor(systemBarColors.statusBarColor);
    }
}

function syncHostPlatformState(html) {
    if (isAndroidTouchEnvironment()) {
        html.dataset.sillydroidHostPlatform = 'android';
        return;
    }

    delete html.dataset.sillydroidHostPlatform;
}

function parsePositiveInteger(value) {
    const parsed = Number.parseInt(String(value ?? '').trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function parseMajorVersion(value) {
    const match = String(value ?? '').match(/\d+/);
    return match ? parsePositiveInteger(match[0]) : 0;
}

function parseChromeMajorFromUserAgent() {
    const match = String(navigator.userAgent || '').match(/(?:Chrome|CriOS)\/(\d+)/i);
    return match ? parsePositiveInteger(match[1]) : 0;
}

function resolveBrowserRuntimeProfile(hostInfo = getHostVersionInfo()) {
    const browserEngine = String(hostInfo?.browserEngine || '').trim().toUpperCase();
    const runtimeName = String(hostInfo?.browserRuntimeName || '').trim();
    const coreName = String(hostInfo?.browserCoreName || '').trim();
    const coreVersion = String(hostInfo?.browserCoreVersion || '').trim();
    const browserVersionName = String(hostInfo?.browserVersionName || '').trim();
    const webViewVersionName = String(hostInfo?.webViewVersionName || '').trim();
    const webViewChromiumVersion = String(hostInfo?.webViewChromiumVersion || '').trim();
    const browserCoreMajor = parsePositiveInteger(hostInfo?.browserCoreMajorVersion)
        || parseMajorVersion(coreVersion)
        || parseMajorVersion(browserVersionName);
    const webViewMajor = parsePositiveInteger(hostInfo?.webViewChromiumMajorVersion)
        || parseMajorVersion(webViewChromiumVersion)
        || parseMajorVersion(webViewVersionName)
        || parseChromeMajorFromUserAgent();
    const isGeckoView = browserEngine === 'GECKOVIEW'
        || /gecko/i.test(coreName)
        || /geckoview/i.test(runtimeName);

    return {
        browserEngine,
        runtimeName,
        coreName,
        coreVersion,
        browserCoreMajor,
        webViewMajor,
        isGeckoView,
    };
}

function resolveThemePerformanceProfile(settings, hostInfo = getHostVersionInfo()) {
    const runtimeProfile = resolveBrowserRuntimeProfile(hostInfo);
    const runtimeThemeFields = {
        // GeckoView 模式下系统 WebView provider 只是旁路信息，不能作为当前页面 CSS/性能规则的 WebView 主版本。
        webViewMajor: runtimeProfile.isGeckoView ? 0 : runtimeProfile.webViewMajor,
        browserCoreMajor: runtimeProfile.browserCoreMajor,
        browserCoreName: runtimeProfile.coreName,
        browserEngine: runtimeProfile.browserEngine,
    };
    const requestedMode = normalizeThemePerformanceMode(settings.themePerformanceMode);
    if (requestedMode === 'simple') {
        return {
            effectiveMode: 'simple',
            reason: '已手动使用简约模式，仅保留大面板毛玻璃，滚动项和小组件禁用实时模糊。',
            ...runtimeThemeFields,
        };
    }

    if (requestedMode === 'quality') {
        return {
            effectiveMode: 'quality',
            reason: '已手动使用高质量模式，保留完整毛玻璃效果。',
            ...runtimeThemeFields,
        };
    }

    const webViewPackageName = String(hostInfo?.webViewPackageName || '').toLowerCase();
    const webViewMajor = runtimeProfile.webViewMajor;
    const browserCoreMajor = runtimeProfile.browserCoreMajor;
    const androidSdkInt = parsePositiveInteger(hostInfo?.androidSdkInt);
    const memoryClassMb = parsePositiveInteger(hostInfo?.appMemoryClassMb);
    const hardwareConcurrency = parsePositiveInteger(navigator.hardwareConcurrency);
    const hasAndroidHostBridge = Boolean(getBridge());
    const isAndroidHost = isAndroidTouchEnvironment();
    const isHuaweiWebView = /huawei|honor/.test(webViewPackageName);
    const reasons = [];

    if (!runtimeProfile.isGeckoView && isHuaweiWebView && webViewMajor > 0 && webViewMajor < huaweiWebViewSafeAutoMajorVersion) {
        reasons.push(`Huawei WebView ${webViewMajor} 命中旧合成层保守规则`);
    }

    if (!runtimeProfile.isGeckoView && webViewMajor > 0 && webViewMajor < webViewSafeAutoMajorVersion) {
        reasons.push(`WebView/Chrome ${webViewMajor} 低于自动高质量阈值 ${webViewSafeAutoMajorVersion}`);
    }

    if (hostInfo?.isLowRamDevice === true) {
        reasons.push('系统标记为低内存设备');
    }

    if (androidSdkInt > 0 && androidSdkInt <= 30) {
        reasons.push(`Android ${androidSdkInt} 的 WebView 合成层较保守`);
    }

    if (memoryClassMb > 0 && memoryClassMb <= 192) {
        reasons.push(`应用内存档 ${memoryClassMb}MB 偏低`);
    }

    if (hardwareConcurrency > 0 && hardwareConcurrency <= 4) {
        reasons.push(`CPU 线程数 ${hardwareConcurrency} 偏低`);
    }

    if (!hasAndroidHostBridge && isAndroidHost && !runtimeProfile.isGeckoView && webViewMajor === 0) {
        reasons.push('外部 Android 触屏浏览器无法读取 WebView 版本');
    }

    if (reasons.length > 0) {
        return {
            effectiveMode: 'simple',
            reason: `自动判定为简约：${reasons.join('，')}。`,
            ...runtimeThemeFields,
        };
    }

    const providerText = runtimeProfile.isGeckoView
        ? `GeckoView${browserCoreMajor > 0 ? ` ${browserCoreMajor}` : ''}`
        : (webViewMajor > 0 ? `WebView/Chrome ${webViewMajor}` : '当前浏览器');
    return {
        effectiveMode: 'quality',
        reason: `自动判定为高质量：${providerText} 未命中旧 WebView / 低资源规则。`,
        ...runtimeThemeFields,
    };
}

function syncNativeSystemBars(settings, resolvedMode) {
    syncNativeSystemBarsFromThemeState(buildThemeRuntimeState(settings, resolvedMode));
}

function getNativeNotificationBridge() {
    const bridge = globalThis.AndroidSystemNotificationBridge;
    if (!bridge || typeof bridge.showNotification !== 'function') {
        return null;
    }

    return bridge;
}

function getMessageEventBinding() {
    if (!eventSource || !event_types || !event_types.MESSAGE_RECEIVED) {
        return null;
    }

    return {
        source: eventSource,
        messageReceived: event_types.MESSAGE_RECEIVED,
    };
}

/**
 * 绑定酒馆的生成生命周期事件，把状态同步到宿主悬浮球。
 * GENERATION_STARTED → 思考中；首个 STREAM_TOKEN_RECEIVED → 输出中；
 * GENERATION_ENDED / STOPPED → 空闲。
 */
function bindGenerationStatusEvents() {
    if (generationStatusHandlersBound || !eventSource || !event_types) {
        return;
    }
    generationStatusHandlersBound = true;

    const setStatus = (status) => {
        if (generationStatus === status) {
            return;
        }
        generationStatus = status;
        pushGenerationStatusToHost();
    };

    const onStarted = () => {
        if (generationStatusResetTimer) {
            clearTimeout(generationStatusResetTimer);
            generationStatusResetTimer = null;
        }
        setStatus('thinking');
    };
    const onToken = () => {
        setStatus('streaming');
    };
    const onToolCalls = () => {
        setStatus('tool');
    };
    const onEnded = () => {
        setStatus('idle');
    };

    try {
        if (event_types.GENERATION_STARTED) {
            eventSource.on(event_types.GENERATION_STARTED, onStarted);
        }
        if (event_types.STREAM_TOKEN_RECEIVED) {
            eventSource.on(event_types.STREAM_TOKEN_RECEIVED, onToken);
        }
        if (event_types.GENERATION_ENDED) {
            eventSource.on(event_types.GENERATION_ENDED, onEnded);
        }
        if (event_types.GENERATION_STOPPED) {
            eventSource.on(event_types.GENERATION_STOPPED, onEnded);
        }
        if (event_types.TOOL_CALLS_PERFORMED) {
            eventSource.on(event_types.TOOL_CALLS_PERFORMED, onToolCalls);
        }
        if (event_types.MESSAGE_RECEIVED) {
            eventSource.on(event_types.MESSAGE_RECEIVED, onEnded);
        }
    } catch (error) {
        console.warn('安卓宿主：绑定生成状态事件失败', error);
    }
}

function pushGenerationStatusToHost() {
    const bridge = getBridge();
    if (!bridge || typeof bridge.setGenerationStatus !== 'function') {
        return;
    }
    try {
        bridge.setGenerationStatus(generationStatus);
    } catch (error) {
        console.warn('安卓宿主：同步生成状态失败', error);
    }
}

function formatVersionSummary(info) {
    if (!info) {
        return '安卓宿主桥不可用';
    }

    const hostVersion = String(info.hostVersion || 'unknown');
    const apkVersionName = String(info.apkVersionName || 'unknown');
    const apkVersionCode = String(info.apkVersionCode || 'unknown');
    const browserRuntime = String(info.browserRuntimeName || '').trim();
    const browserCore = String(info.browserCoreName || '').trim();
    const browserCoreVersion = String(info.browserCoreVersion || '').trim();
    const webViewVersion = String(info.webViewVersionName || '').trim();
    const webViewPackage = String(info.webViewPackageName || '').trim();
    const browserSummary = browserRuntime
        ? ` | 浏览器 ${browserRuntime}${browserCore ? ` ${browserCore}` : ''}${browserCoreVersion ? ` ${browserCoreVersion}` : ''}`
        : '';
    const webViewSummary = webViewVersion ? ` | WebView ${webViewVersion}${webViewPackage ? ` (${webViewPackage})` : ''}` : '';
    return `宿主 ${hostVersion} | APK ${apkVersionName} (${apkVersionCode})${browserSummary}${webViewSummary}`;
}

function getHostVersionInfo() {
    const bridge = getBridge();
    if (!bridge) {
        return null;
    }

    try {
        return JSON.parse(String(bridge.getHostVersionInfo() || '{}'));
    } catch (error) {
        console.error('安卓宿主：解析版本信息失败', error);
        return null;
    }
}

function openVersionPopup() {
    const info = getHostVersionInfo();
    const content = document.createElement('div');
    content.classList.add('sillydroid-host-version-popup');
    content.style.display = 'flex';
    content.style.flexDirection = 'column';
    content.style.gap = '10px';

    const description = document.createElement('p');
    description.style.margin = '0';
    description.textContent = info
        ? '这里展示安卓宿主版本和 APK 版本信息。'
        : '当前页面无法连接安卓宿主桥。';
    content.appendChild(description);

    if (info) {
        const versionLine = document.createElement('div');
        versionLine.textContent = formatVersionSummary(info);
        content.appendChild(versionLine);

        const serviceLine = document.createElement('div');
        serviceLine.textContent = info.serverReady ? '本地服务：运行中' : '本地服务：启动中或已暂停';
        content.appendChild(serviceLine);
    }

    const popup = new Popup(content, POPUP_TYPE.TEXT, '', {
        okButton: '关闭',
        cancelButton: false,
    });

    void popup.show();
}

async function openSettingsCommand() {
    const bridge = getBridge();
    if (!bridge || typeof bridge.openSettings !== 'function') {
        toastr.warning('当前页面无法连接安卓宿主桥。', popupTitle);
        return;
    }

    const opened = bridge.openSettings() === true;
    if (opened) {
        toastr.success('正在打开宿主设置。', popupTitle);
    } else {
        toastr.warning('宿主设置已在打开中。', popupTitle);
    }
}

async function openCurrentPageInBrowserCommand() {
    const bridge = getBridge();
    if (!bridge || typeof bridge.openCurrentPageInBrowser !== 'function') {
        toastr.warning('当前页面无法连接安卓宿主浏览器桥。', popupTitle);
        return;
    }

    const opened = bridge.openCurrentPageInBrowser() === true;
    if (opened) {
        toastr.success('正在通过系统浏览器打开当前页面。', popupTitle);
    } else {
        toastr.warning('当前无法在系统浏览器中打开酒馆页面。', popupTitle);
    }
}

async function reloadTavernCommand() {
    const bridge = getBridge();
    if (!bridge || typeof bridge.reloadTavern !== 'function') {
        toastr.warning('当前页面无法连接安卓宿主刷新桥。', popupTitle);
        return;
    }

    const reloaded = bridge.reloadTavern() === true;
    if (reloaded) {
        toastr.success('正在刷新酒馆页面。', popupTitle);
    } else {
        toastr.warning('当前无法刷新酒馆页面。', popupTitle);
    }
}

function showSystemMessageNotification() {
    const bridge = getNativeNotificationBridge();
    if (!bridge) {
        return;
    }

    bridge.showNotification(JSON.stringify({
        notificationId: `st-message-${Date.now()}`,
        title: 'SillyTavern',
        body: '您收到了新消息',
    }));
}

async function playNotificationSound() {
    const bridge = getNativeNotificationBridge();
    if (!bridge || typeof bridge.playAlertSound !== 'function') {
        return false;
    }

    // 提示音只走 Android 宿主原生播放；WebView/GeckoView 后台时网页音频不可靠。
    return bridge.playAlertSound() === true;
}

function shouldListenForMessages() {
    const settings = getExtensionSettings();
    return settings.enableNotification === true || settings.enableSoundNotification === true;
}

function handleMessageReceivedForAlerts() {
    const settings = getExtensionSettings();

    if (settings.enableNotification === true) {
        showSystemMessageNotification();
    }

    if (settings.enableSoundNotification === true) {
        void playNotificationSound().catch(error => {
            console.warn('安卓宿主：播放提示音失败', error);
        });
    }
}

function attachMessageAlertListener() {
    if (messageAlertHandler) {
        return;
    }

    const binding = getMessageEventBinding();
    if (!binding) {
        return;
    }

    messageAlertHandler = handleMessageReceivedForAlerts;
    binding.source.on(binding.messageReceived, messageAlertHandler);
}

function detachMessageAlertListener() {
    if (!messageAlertHandler) {
        return;
    }

    const binding = getMessageEventBinding();
    if (binding) {
        binding.source.removeListener(binding.messageReceived, messageAlertHandler);
    }

    messageAlertHandler = null;
}

function syncMessageAlertListener() {
    if (shouldListenForMessages()) {
        attachMessageAlertListener();
    } else {
        detachMessageAlertListener();
    }
}

async function setNotificationPushEnabled(enabled) {
    if (enabled) {
        const bridge = getNativeNotificationBridge();
        if (!bridge) {
            toastr.warning('安卓通知桥不可用，请确认应用版本。', popupTitle);
            return { updated: false };
        }

        if (typeof bridge.permissionState === 'function' && bridge.permissionState() !== 'granted') {
            if (typeof bridge.requestPermission === 'function') {
                bridge.requestPermission();
            }

            await new Promise(resolve => setTimeout(resolve, 600));

            if (typeof bridge.permissionState === 'function' && bridge.permissionState() !== 'granted') {
                toastr.warning('尚未获得通知权限，请在系统设置中允许通知后再试。', popupTitle);
                return { updated: false };
            }
        }
    }

    saveExtensionSetting('enableNotification', enabled);
    syncMessageAlertListener();
    toastr[enabled ? 'success' : 'info'](enabled ? '已开启消息通知。' : '已关闭消息通知。', popupTitle);
    return { updated: true };
}

async function setSoundNotificationEnabled(enabled) {
    if (enabled) {
        const canPlaySound = await playNotificationSound().catch(error => {
            console.warn('安卓宿主：初始化提示音失败', error);
            return false;
        });

        if (!canPlaySound) {
            toastr.warning('当前安卓宿主不支持提示音。', popupTitle);
            return { updated: false };
        }
    }

    saveExtensionSetting('enableSoundNotification', enabled);
    syncMessageAlertListener();
    toastr[enabled ? 'success' : 'info'](enabled ? '已开启声音通知。' : '已关闭声音通知。', popupTitle);
    return { updated: true };
}

async function setFloatingBubbleEnabled(enabled) {
    const bridge = getBridge();
    if (!bridge || typeof bridge.setFloatingLogsBubbleEnabled !== 'function') {
        toastr.warning('安卓悬浮球桥不可用，请确认应用版本。', popupTitle);
        return { updated: false };
    }

    const updated = bridge.setFloatingLogsBubbleEnabled(enabled) === true;
    if (!updated) {
        toastr.warning(enabled ? '暂时无法启用悬浮球。' : '暂时无法关闭悬浮球。', popupTitle);
        return { updated: false };
    }

    // 悬浮球状态以宿主 SharedPreferences 为唯一事实源，避免扩展本地缓存把首次打开面板的状态带偏。
    toastr[enabled ? 'success' : 'info'](enabled ? '已启用悬浮球。' : '已关闭悬浮球。', popupTitle);
    return { updated: true };
}

async function setWebViewPullRefreshEnabled(enabled) {
    const bridge = getBridge();
    if (!bridge || typeof bridge.setWebViewPullRefreshEnabled !== 'function') {
        toastr.warning('安卓下拉刷新桥不可用，请确认应用版本。', popupTitle);
        return { updated: false };
    }

    const updated = bridge.setWebViewPullRefreshEnabled(enabled) === true;
    if (!updated) {
        toastr.warning(enabled ? '暂时无法启用下拉刷新。' : '暂时无法关闭下拉刷新。', popupTitle);
        return { updated: false };
    }

    toastr[enabled ? 'success' : 'info'](enabled ? '已启用下拉刷新。' : '已关闭下拉刷新。', popupTitle);
    return { updated: true };
}

function removeThemeStylesheet() {
    document.getElementById(themeStylesheetId)?.remove();
}

function removeThemeCustomProperties() {
    document.documentElement.style.removeProperty('--sillydroid-theme-primary');
    document.documentElement.style.removeProperty('--sillydroid-theme-accent');
    document.documentElement.style.removeProperty('--sillydroid-theme-secondary');
}

function ensureThemeStylesheet(theme) {
    const stylesheetPath = themeStylesheets[theme];
    if (!stylesheetPath) {
        removeThemeStylesheet();
        return;
    }

    const existingLink = document.getElementById(themeStylesheetId);
    if (existingLink instanceof HTMLLinkElement) {
        if (existingLink.href.endsWith(stylesheetPath)) {
            return;
        }

        existingLink.remove();
    }

    const link = document.createElement('link');
    link.id = themeStylesheetId;
    link.rel = 'stylesheet';
    // WebView 会缓存扩展 CSS；主题文件带版本参数，确保热更新和测试包能立刻读取最新毛玻璃覆盖。
    link.href = stylesheetPath;
    document.head.appendChild(link);
}

function resolveThemeMode(mode) {
    if (mode !== 'auto') {
        return mode;
    }

    const nativeThemeSelect = document.getElementById('themes');
    const selectedText = nativeThemeSelect instanceof HTMLSelectElement
        ? `${nativeThemeSelect.value} ${nativeThemeSelect.selectedOptions?.[0]?.textContent || ''}`.toLowerCase()
        : '';

    if (/light|day|white|浅|亮|白/.test(selectedText)) {
        return 'light';
    }

    if (/dark|night|black|深|暗|黑|夜/.test(selectedText)) {
        return 'dark';
    }

    return globalThis.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function bindNativeThemeRefresh() {
    const nativeThemeSelect = document.getElementById('themes');
    if (!(nativeThemeSelect instanceof HTMLSelectElement) || nativeThemeSelect.dataset[themeNativeObserverId]) {
        return;
    }

    nativeThemeSelect.dataset[themeNativeObserverId] = 'true';
    nativeThemeSelect.addEventListener('change', () => {
        window.setTimeout(applyThemeState, 80);
    });
}

function shouldUnifyAndroidMultipleSelect(settings = getExtensionSettings()) {
    // 原生 select[multiple] 在不同 WebView 上外观差异很大；该开关显式恢复旧 Select2 统一版本，
    // 但不再默认开启，避免默认主题无意改动世界书、触发器、角色筛选等业务控件。
    return settings.unifyAndroidMultipleSelect === true;
}

function applyCompactChatLayoutState(settings = getExtensionSettings()) {
    const html = document.documentElement;
    const enabled = settings.compactChatLayout === true;
    if (enabled) {
        // 紧凑模式只暴露状态标记，布局由 CSS 处理；禁止移动聊天 DOM，避免破坏上游 swipe/按钮逻辑。
        // 该开关是宿主独立功能，不能被默认主题门控；否则默认主题下会丢失用户已启用的紧凑布局。
        html.dataset.sillydroidChatCompact = 'true';
        return;
    }

    delete html.dataset.sillydroidChatCompact;
}

function applyThemeState() {
    const settings = getExtensionSettings();
    const html = document.documentElement;
    const enabled = settings.theme !== 'default';
    const resolvedMode = resolveThemeMode(settings.themeMode);

    bindNativeThemeRefresh();
    syncHostPlatformState(html);
    applyCompactChatLayoutState(settings);

    if (!enabled) {
        const themeState = buildThemeRuntimeState(settings, resolvedMode);
        removeThemeStylesheet();
        removeThemeCustomProperties();
        delete html.dataset.sillydroidTheme;
        delete html.dataset.sillydroidThemeMode;
        delete html.dataset.sillydroidThemeResolvedMode;
        delete html.dataset.sillydroidThemePerformance;
        delete html.dataset.sillydroidThemeEffectivePerformance;
        delete html.dataset.sillydroidThemePerformanceReason;
        delete html.dataset.sillydroidWebviewMajor;
        delete html.dataset.sillydroidBrowserEngine;
        delete html.dataset.sillydroidBrowserCore;
        delete html.dataset.sillydroidBrowserCoreMajor;
        persistStartupThemeState(themeState);
        syncNativeSystemBarsFromThemeState(themeState);
        return;
    }

    // JS 只接入酒馆主题链路、注入主题色变量并暴露全局状态；具体视觉覆盖和过渡动画都收敛在主题 CSS 文件内。
    const themeState = buildThemeRuntimeState(settings, resolvedMode);
    ensureThemeStylesheet(settings.theme);
    applyThemeCustomProperties(themeState);
    applyThemeDataset(themeState);
    persistStartupThemeState(themeState);
    syncNativeSystemBarsFromThemeState(themeState);
}

function bindHostVersionInfoRefresh() {
    const html = document.documentElement;
    if (!html || html.dataset.sillydroidHostVersionInfoBound) {
        return;
    }

    html.dataset.sillydroidHostVersionInfoBound = 'true';
    window.addEventListener('sillydroidHostVersionInfoChanged', () => {
        // GeckoView 的 native messaging 是异步链路；首次渲染可能先拿到默认缓存，
        // 宿主真实版本返回后必须刷新主题性能档和设置面板，避免按系统 WebView 信息误判。
        applyThemeState();
        syncSettingsPanel();
    });
}

function setTheme(theme) {
    const normalizedTheme = normalizeTheme(theme);
    saveExtensionSetting('theme', normalizedTheme);
    syncSettingsPanel();
    toastr.success(`已切换到${normalizedTheme === 'glass' ? '毛玻璃' : '默认'}主题。`, popupTitle);
}

function setThemeMode(mode) {
    const normalizedMode = normalizeThemeMode(mode);
    saveExtensionSetting('themeMode', normalizedMode);
    syncSettingsPanel();
    toastr.success(`主题模式已切换为${themeModeChoices.find(choice => choice.value === normalizedMode)?.label || '自动'}。`, popupTitle);
}

function setThemePerformanceMode(mode) {
    const normalizedMode = normalizeThemePerformanceMode(mode);
    saveExtensionSetting('themePerformanceMode', normalizedMode);
    syncSettingsPanel();
    toastr.success(`毛玻璃性能模式已切换为${themePerformanceChoices.find(choice => choice.value === normalizedMode)?.label || '自动'}。`, popupTitle);
}

function setCompactChatLayoutEnabled(enabled) {
    const normalizedEnabled = enabled === true;
    saveExtensionSetting('compactChatLayout', normalizedEnabled);
    syncSettingsPanel();
    toastr[normalizedEnabled ? 'success' : 'info'](normalizedEnabled ? '已启用聊天紧凑模式。' : '已关闭聊天紧凑模式。', popupTitle);
}

function setLiteShellEnabled(enabled) {
    const normalizedEnabled = enabled !== false;
    saveExtensionSetting('liteShellEnabled', normalizedEnabled);
    syncSettingsPanel();
    syncLiteShellVisibility(normalizedEnabled);
    toastr[normalizedEnabled ? 'success' : 'info'](
        normalizedEnabled ? '已启用 Lite 外壳界面。' : '已切换为经典界面，左下角小按钮可随时切回外壳。',
        popupTitle
    );
}

function setUnifyAndroidMultipleSelectEnabled(enabled) {
    const normalizedEnabled = enabled === true;
    saveExtensionSetting('unifyAndroidMultipleSelect', normalizedEnabled);
    syncSettingsPanel();
    if (normalizedEnabled) {
        destroyAndroidMultipleSelect2();
        observeAndroidMultipleSelect2();
        ensureAndroidMultipleSelect2();
    } else {
        destroyAndroidMultipleSelect2();
    }
    toastr[normalizedEnabled ? 'success' : 'info'](normalizedEnabled ? '已全局统一安卓多选框。' : '已恢复系统原生多选框。', popupTitle);
}

function setThemeAccentColor(color, options = {}) {
    const normalizedColor = normalizeThemeColor(color, defaultSettings.themeAccentColor);
    const shouldPersist = options.persist !== false;
    if (getExtensionSettings().themeAccentColor === normalizedColor) {
        syncThemeColorControlByRole('accent', normalizedColor, options);
        return;
    }

    if (shouldPersist) {
        saveExtensionSetting('themeAccentColor', normalizedColor);
    }
    syncThemeColorControlByRole('accent', normalizedColor, options);
}

function setThemeSecondaryColor(color, options = {}) {
    const normalizedColor = normalizeThemeColor(color, defaultSettings.themeSecondaryColor);
    const shouldPersist = options.persist !== false;
    if (getExtensionSettings().themeSecondaryColor === normalizedColor) {
        syncThemeColorControlByRole('secondary', normalizedColor, options);
        return;
    }

    if (shouldPersist) {
        saveExtensionSetting('themeSecondaryColor', normalizedColor);
    }
    syncThemeColorControlByRole('secondary', normalizedColor, options);
}

function setThemeColorByRole(colorRole, color, options = {}) {
    if (colorRole === 'secondary') {
        setThemeSecondaryColor(color, options);
        return;
    }

    setThemeAccentColor(color, options);
}

function normalizeThemeColorRole(colorRole) {
    return colorRole === 'secondary' ? 'secondary' : 'accent';
}

function getThemeColorDefaultByRole(colorRole) {
    return normalizeThemeColorRole(colorRole) === 'secondary'
        ? defaultSettings.themeSecondaryColor
        : defaultSettings.themeAccentColor;
}

function syncLiveThemeColorProperties(colorRole, color, options = {}) {
    const settings = getExtensionSettings();
    if (settings.theme === 'default') {
        return;
    }

    const normalizedRole = normalizeThemeColorRole(colorRole);
    const normalizedColor = normalizeThemeColor(color, getThemeColorDefaultByRole(normalizedRole));
    const nextSettings = {
        ...settings,
        themeAccentColor: normalizedRole === 'accent' ? normalizedColor : settings.themeAccentColor,
        themeSecondaryColor: normalizedRole === 'secondary' ? normalizedColor : settings.themeSecondaryColor,
    };
    const html = document.documentElement;

    // 颜色面板可能被提升到扩展菜单顶层；选色后必须同步全局主题变量，避免外层预览变了但实际主题仍停在旧主色。
    if (normalizedRole === 'secondary') {
        html.style.setProperty('--sillydroid-theme-secondary', normalizedColor);
    } else {
        html.style.setProperty('--sillydroid-theme-primary', normalizedColor);
        html.style.setProperty('--sillydroid-theme-accent', normalizedColor);
    }

    const resolvedMode = resolveThemeMode(nextSettings.themeMode);
    const themeState = buildThemeRuntimeState(nextSettings, resolvedMode);
    if (options.persistStartupState !== false) {
        persistStartupThemeState(themeState);
    }
    syncNativeSystemBarsFromThemeState(themeState);
}

function createColorChannelControl(colorRole, channel, label, value) {
    const wrapper = document.createElement('label');
    wrapper.classList.add('sillydroid-host-color-channel-row');
    wrapper.dataset.sillydroidColorChannel = channel;

    const labelText = document.createElement('span');
    labelText.classList.add('sillydroid-host-color-channel-label');
    labelText.textContent = label;

    const input = document.createElement('input');
    input.classList.add('sillydroid-host-color-channel');
    input.type = 'range';
    input.min = '0';
    input.max = channel === 'h' ? '359' : '100';
    input.step = '1';
    input.value = String(value);
    input.dataset.sillydroidColorRole = colorRole;
    input.dataset.sillydroidColorChannel = channel;
    const channelName = channel === 'h' ? '色相' : channel === 's' ? '饱和度' : '明度';
    input.setAttribute('aria-label', `${channelName} 通道`);

    const valueText = document.createElement('span');
    valueText.classList.add('sillydroid-host-color-channel-value');
    valueText.textContent = formatHslChannelValue(channel, value);

    wrapper.append(labelText, input, valueText);
    return wrapper;
}

function createSection(title) {
    const section = document.createElement('fieldset');
    section.classList.add('sillydroid-host-section');

    const legend = document.createElement('legend');
    legend.classList.add('sillydroid-host-section-title');
    legend.textContent = title;
    section.appendChild(legend);

    return section;
}

function createGrid(columns = 3) {
    const grid = document.createElement('div');
    grid.classList.add('sillydroid-host-grid');
    if (columns !== 3) {
        grid.style.setProperty('--sillydroid-host-columns', String(columns));
    }
    return grid;
}

function createActionButton(id, text, iconClass) {
    const button = document.createElement('button');
    button.classList.add('menu_button', 'sillydroid-host-control', 'sillydroid-host-action-button');
    button.type = 'button';
    button.id = id;

    if (iconClass) {
        const icon = document.createElement('i');
        icon.className = iconClass;
        button.appendChild(icon);
    }

    const label = document.createElement('span');
    label.textContent = text;
    button.appendChild(label);
    return button;
}

function createSwitchControl(id, text, checked) {
    const row = document.createElement('label');
    row.classList.add('sillydroid-host-control', 'sillydroid-host-switch');
    row.htmlFor = id;

    const input = document.createElement('input');
    input.id = id;
    input.type = 'checkbox';
    input.checked = checked;

    const label = document.createElement('span');
    label.classList.add('sillydroid-host-switch-label');
    label.textContent = text;

    const track = document.createElement('span');
    track.classList.add('sillydroid-host-switch-track');
    track.setAttribute('aria-hidden', 'true');

    row.appendChild(label);
    row.appendChild(input);
    row.appendChild(track);
    return row;
}

function createSelectControl(id, text, choices, selectedValue) {
    const row = document.createElement('label');
    row.classList.add('sillydroid-host-control', 'sillydroid-host-select-control');
    row.htmlFor = id;

    const label = document.createElement('span');
    label.classList.add('sillydroid-host-select-label');
    label.textContent = text;

    const select = document.createElement('select');
    select.id = id;
    select.classList.add('text_pole', 'sillydroid-host-select');

    choices.forEach(choice => {
        const option = document.createElement('option');
        option.value = choice.value;
        option.textContent = choice.label;
        option.selected = choice.value === selectedValue;
        select.appendChild(option);
    });

    row.appendChild(label);
    row.appendChild(select);
    return row;
}

function createColorControl(id, text, value, presets, colorRole) {
    const row = document.createElement('div');
    row.classList.add('sillydroid-host-control', 'sillydroid-host-color-control');
    row.dataset.sillydroidColorRole = colorRole;
    row.style.setProperty('--sillydroid-host-color-value', value);

    const label = document.createElement('span');
    label.classList.add('sillydroid-host-select-label');
    label.textContent = text;

    const controls = document.createElement('div');
    controls.classList.add('sillydroid-host-color-controls');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.classList.add('sillydroid-host-color-trigger');
    trigger.dataset.sillydroidColorRole = colorRole;
    trigger.setAttribute('aria-label', `打开${text}颜色面板`);
    trigger.setAttribute('aria-expanded', 'false');

    const preview = document.createElement('span');
    preview.classList.add('sillydroid-host-color-preview');
    preview.style.setProperty('--sillydroid-host-color-value', value);
    setImportantColorBackground(preview, value);
    preview.setAttribute('aria-hidden', 'true');

    const valueText = document.createElement('span');
    valueText.classList.add('sillydroid-host-color-value-text');
    valueText.textContent = value;

    trigger.append(preview, valueText);

    const customPreview = document.createElement('button');
    customPreview.id = id;
    customPreview.type = 'button';
    customPreview.classList.add('sillydroid-host-custom-color-preview');
    customPreview.dataset.sillydroidColorRole = colorRole;
    customPreview.style.setProperty('--sillydroid-host-color-value', value);
    setImportantColorBackground(customPreview, value);
    customPreview.setAttribute('aria-label', `编辑${text}自定义颜色`);
    customPreview.title = `${text} ${value}`;

    const codeInput = document.createElement('input');
    codeInput.id = `${id}_code`;
    codeInput.classList.add('text_pole', 'sillydroid-host-color-code');
    codeInput.type = 'text';
    codeInput.inputMode = 'text';
    codeInput.maxLength = 7;
    codeInput.value = value;
    codeInput.setAttribute('aria-label', `${text} HEX`);
    codeInput.setAttribute('spellcheck', 'false');

    const panel = document.createElement('div');
    panel.classList.add('sillydroid-host-color-panel');
    panel.hidden = true;
    panel.dataset.sillydroidColorRole = colorRole;
    bindThemeColorPanelIsolation(panel);

    const presetTitle = document.createElement('div');
    presetTitle.classList.add('sillydroid-host-color-panel-title');
    presetTitle.textContent = '推荐颜色';
    panel.appendChild(presetTitle);

    if (Array.isArray(presets) && presets.length > 0) {
        const swatches = document.createElement('div');
        swatches.classList.add('sillydroid-host-color-swatches');
        swatches.setAttribute('aria-label', `${text}推荐色`);

        presets.forEach(preset => {
            const button = document.createElement('button');
            button.type = 'button';
            button.classList.add('sillydroid-host-color-swatch');
            button.dataset.sillydroidColorRole = colorRole;
            button.dataset.sillydroidColor = preset.color;
            button.style.setProperty('--sillydroid-host-swatch-color', preset.color);
            // 推荐色是控件内容本身，直接写入内联背景，避免全局 button 主题规则覆盖成空心圆。
            setImportantColorBackground(button, preset.color);
            button.title = `${preset.label} ${preset.color}`;
            button.setAttribute('aria-label', `使用${preset.label}${preset.color}`);
            swatches.appendChild(button);
        });

        panel.appendChild(swatches);
    }

    const customTitle = document.createElement('div');
    customTitle.classList.add('sillydroid-host-color-panel-title');
    customTitle.textContent = '自定义';

    const customGroup = document.createElement('div');
    customGroup.classList.add('sillydroid-host-color-input-group');
    customGroup.append(customPreview, codeInput);

    const channels = document.createElement('div');
    channels.classList.add('sillydroid-host-color-channel-grid');
    channels.setAttribute('aria-label', `${text}自定义颜色`);
    const { h, s, l } = hexToHsl(value);
    channels.append(
        createColorChannelControl(colorRole, 'h', '色相', h),
        createColorChannelControl(colorRole, 's', '饱和度', s),
        createColorChannelControl(colorRole, 'l', '明度', l)
    );

    // 自定义颜色只走 Web 内 HEX + HSL 滑杆，不调用 Android / WebView 原生颜色选择器。
    panel.append(customTitle, customGroup, channels);
    controls.append(trigger, panel);
    row.appendChild(label);
    row.appendChild(controls);
    return row;
}

function createThemePerformanceNotice() {
    const notice = document.createElement('div');
    notice.id = 'sillydroid_android_host_theme_notice';
    notice.classList.add('sillydroid-host-theme-notice');
    // 毛玻璃会触发更多透明层、模糊和阴影合成；提示固定跟随设置项，避免用户误以为是宿主卡顿。
    const warning = document.createElement('span');
    warning.textContent = '提示：毛玻璃会增加 WebView / GPU 渲染负担，低端机、长聊天或多弹窗场景可能出现卡顿、闪烁。';

    const status = document.createElement('span');
    status.id = 'sillydroid_android_host_theme_performance_status';
    status.classList.add('sillydroid-host-theme-performance-status');

    notice.append(warning, status);
    return notice;
}

function buildSettingsPanel() {
    const settings = getExtensionSettings();
    const hostInfo = getHostVersionInfo();
    const hostManagedState = resolveHostManagedSwitchState(hostInfo);
    const hostCapabilities = resolveHostPanelCapabilities(hostInfo);
    const existingPanel = document.getElementById(settingsPanelId);
    if (existingPanel) {
        return existingPanel;
    }

    const wrapper = document.createElement('div');
    wrapper.classList.add('inline-drawer', 'sillydroid-host-panel');
    wrapper.id = settingsPanelId;

    const header = document.createElement('div');
    header.classList.add('inline-drawer-toggle', 'inline-drawer-header');

    const title = document.createElement('b');
    title.textContent = popupTitle;
    header.appendChild(title);

    const icon = document.createElement('div');
    icon.classList.add('inline-drawer-icon', 'fa-solid', 'fa-circle-chevron-down', 'down');
    header.appendChild(icon);

    const content = document.createElement('div');
    content.classList.add('inline-drawer-content', 'sillydroid-host-content');

    const hostSection = createSection('宿主设置');
    const versionSummary = document.createElement('div');
    versionSummary.id = 'sillydroid_android_host_version_summary';
    versionSummary.classList.add('sillydroid-host-version-line');
    versionSummary.textContent = formatVersionSummary(hostInfo);
    versionSummary.toggleAttribute('hidden', !hostCapabilities.showVersionSummary);

    const hostGrid = createGrid(3);
    const openSettingsButton = createActionButton('sillydroid_android_host_open_settings', '打开设置', 'fa-solid fa-sliders');
    openSettingsButton.toggleAttribute('hidden', !hostCapabilities.canOpenSettings);
    hostGrid.appendChild(openSettingsButton);

    const openCurrentPageInBrowserButton = createActionButton('sillydroid_android_host_open_current_page_in_browser', '在浏览器中打开', 'fa-solid fa-arrow-up-right-from-square');
    openCurrentPageInBrowserButton.toggleAttribute('hidden', !hostCapabilities.canOpenCurrentPageInBrowser);
    hostGrid.appendChild(openCurrentPageInBrowserButton);

    const reloadButton = createActionButton('sillydroid_android_host_reload_tavern', '刷新', 'fa-solid fa-rotate-right');
    reloadButton.toggleAttribute('hidden', !hostCapabilities.canReloadTavern);
    hostGrid.appendChild(reloadButton);

    const versionButton = createActionButton('sillydroid_android_host_version_info', '版本说明', 'fa-solid fa-circle-info');
    versionButton.toggleAttribute('hidden', !hostCapabilities.showVersionSummary);
    hostGrid.appendChild(versionButton);

    const floatingBubbleSwitch = createSwitchControl(
        'sillydroid_android_host_floating_bubble',
        '悬浮球',
        hostManagedState.floatingBubbleEnabled
    );
    floatingBubbleSwitch.toggleAttribute('hidden', !hostCapabilities.canToggleFloatingBubble);
    hostGrid.appendChild(floatingBubbleSwitch);

    const pullRefreshSwitch = createSwitchControl(
        'sillydroid_android_host_pull_refresh',
        '下拉刷新',
        hostManagedState.pullRefreshEnabled
    );
    pullRefreshSwitch.toggleAttribute('hidden', !hostCapabilities.canTogglePullRefresh);
    hostGrid.appendChild(pullRefreshSwitch);

    hostGrid.appendChild(createSwitchControl(
        'sillydroid_android_host_compact_chat',
        '聊天紧凑模式',
        settings.compactChatLayout === true
    ));
    hostGrid.appendChild(createSwitchControl(
        'sillydroid_android_host_unify_multiple_select',
        '统一多选框',
        settings.unifyAndroidMultipleSelect === true
    ));
    hostGrid.appendChild(createSwitchControl(
        'sillydroid_android_host_lite_shell',
        'Lite 外壳界面',
        settings.liteShellEnabled !== false
    ));
    hostSection.appendChild(versionSummary);
    hostSection.appendChild(hostGrid);

    const notificationSection = createSection('通知');
    const notificationGrid = createGrid(3);
    notificationGrid.appendChild(createSwitchControl(
        'sillydroid_android_host_notification',
        '消息通知',
        settings.enableNotification === true
    ));
    notificationGrid.appendChild(createSwitchControl(
        'sillydroid_android_host_sound_notification',
        '提示音',
        settings.enableSoundNotification === true
    ));
    notificationSection.appendChild(notificationGrid);
    notificationSection.toggleAttribute('hidden', !hostCapabilities.showNotificationSection);

    const themeSection = createSection('主题切换');
    const themeGrid = createGrid(3);
    themeGrid.appendChild(createSelectControl(
        'sillydroid_android_host_theme',
        '主题风格',
        themeChoices,
        settings.theme
    ));
    themeGrid.appendChild(createSelectControl(
        'sillydroid_android_host_theme_mode',
        '明暗模式',
        themeModeChoices,
        settings.themeMode
    ));
    themeGrid.appendChild(createSelectControl(
        'sillydroid_android_host_theme_performance',
        '性能模式',
        themePerformanceChoices,
        settings.themePerformanceMode
    ));
    themeGrid.appendChild(createColorControl(
        'sillydroid_android_host_theme_accent',
        '主题主色',
        settings.themeAccentColor,
        themeAccentColorPresets,
        'accent'
    ));
    themeGrid.appendChild(createColorControl(
        'sillydroid_android_host_theme_secondary',
        '主题辅色',
        settings.themeSecondaryColor,
        themeSecondaryColorPresets,
        'secondary'
    ));
    themeSection.appendChild(themeGrid);
    themeSection.appendChild(createThemePerformanceNotice());

    content.appendChild(hostSection);
    content.appendChild(notificationSection);
    content.appendChild(themeSection);

    wrapper.appendChild(header);
    wrapper.appendChild(content);
    return wrapper;
}

function syncSettingsPanel() {
    const settings = getExtensionSettings();
    const hostInfo = getHostVersionInfo();
    const hostManagedState = resolveHostManagedSwitchState(hostInfo);
    const hostCapabilities = resolveHostPanelCapabilities(hostInfo);
    const panel = document.getElementById(settingsPanelId);
    const openSettingsButton = document.getElementById('sillydroid_android_host_open_settings');
    const openCurrentPageInBrowserButton = document.getElementById('sillydroid_android_host_open_current_page_in_browser');
    const reloadButton = document.getElementById('sillydroid_android_host_reload_tavern');
    const versionButton = document.getElementById('sillydroid_android_host_version_info');
    const bubbleToggle = document.getElementById('sillydroid_android_host_floating_bubble');
    const pullRefreshToggle = document.getElementById('sillydroid_android_host_pull_refresh');
    const compactChatToggle = document.getElementById('sillydroid_android_host_compact_chat');
    const unifyMultipleSelectToggle = document.getElementById('sillydroid_android_host_unify_multiple_select');
    const liteShellToggle = document.getElementById('sillydroid_android_host_lite_shell');
    const notificationToggle = document.getElementById('sillydroid_android_host_notification');
    const soundNotificationToggle = document.getElementById('sillydroid_android_host_sound_notification');
    const themeSelect = document.getElementById('sillydroid_android_host_theme');
    const themeModeSelect = document.getElementById('sillydroid_android_host_theme_mode');
    const themePerformanceSelect = document.getElementById('sillydroid_android_host_theme_performance');
    const themeAccentInput = document.getElementById('sillydroid_android_host_theme_accent');
    const themeAccentCodeInput = document.getElementById('sillydroid_android_host_theme_accent_code');
    const themeSecondaryInput = document.getElementById('sillydroid_android_host_theme_secondary');
    const themeSecondaryCodeInput = document.getElementById('sillydroid_android_host_theme_secondary_code');
    const themeNotice = document.getElementById('sillydroid_android_host_theme_notice');
    const themePerformanceStatus = document.getElementById('sillydroid_android_host_theme_performance_status');
    const versionSummary = document.getElementById('sillydroid_android_host_version_summary');

    if (panel instanceof HTMLElement) {
        panel.classList.add('sillydroid-host-panel');
        panel.dataset.sillydroidTheme = settings.theme;
        panel.dataset.sillydroidThemePerformance = settings.themePerformanceMode;
    }

    setElementHidden(openSettingsButton, !hostCapabilities.canOpenSettings);
    setElementHidden(openCurrentPageInBrowserButton, !hostCapabilities.canOpenCurrentPageInBrowser);
    setElementHidden(reloadButton, !hostCapabilities.canReloadTavern);
    setElementHidden(versionButton, !hostCapabilities.showVersionSummary);

    if (bubbleToggle instanceof HTMLInputElement) {
        setElementHidden(bubbleToggle.closest('.sillydroid-host-control'), !hostCapabilities.canToggleFloatingBubble);
        bubbleToggle.checked = hostManagedState.floatingBubbleEnabled;
    }

    if (pullRefreshToggle instanceof HTMLInputElement) {
        setElementHidden(pullRefreshToggle.closest('.sillydroid-host-control'), !hostCapabilities.canTogglePullRefresh);
        pullRefreshToggle.checked = hostManagedState.pullRefreshEnabled;
    }

    if (compactChatToggle instanceof HTMLInputElement) {
        compactChatToggle.checked = settings.compactChatLayout === true;
    }

    if (unifyMultipleSelectToggle instanceof HTMLInputElement) {
        unifyMultipleSelectToggle.checked = settings.unifyAndroidMultipleSelect === true;
    }

    if (liteShellToggle instanceof HTMLInputElement) {
        liteShellToggle.checked = settings.liteShellEnabled !== false;
    }

    if (notificationToggle instanceof HTMLInputElement) {
        notificationToggle.checked = settings.enableNotification === true;
    }

    if (soundNotificationToggle instanceof HTMLInputElement) {
        soundNotificationToggle.checked = settings.enableSoundNotification === true;
    }

    setElementHidden(notificationToggle instanceof HTMLElement ? notificationToggle.closest('.sillydroid-host-section') : null, !hostCapabilities.showNotificationSection);

    if (themeSelect instanceof HTMLSelectElement) {
        themeSelect.value = settings.theme;
    }

    if (themeModeSelect instanceof HTMLSelectElement) {
        themeModeSelect.value = settings.themeMode;
        themeModeSelect.closest('.sillydroid-host-select-control')?.toggleAttribute('hidden', settings.theme === 'default');
    }

    if (themePerformanceSelect instanceof HTMLSelectElement) {
        themePerformanceSelect.value = settings.themePerformanceMode;
        themePerformanceSelect.closest('.sillydroid-host-select-control')?.toggleAttribute('hidden', settings.theme === 'default');
    }

    if (themeAccentInput instanceof HTMLElement) {
        syncThemeColorPicker(themeAccentInput, settings.themeAccentColor);
        themeAccentInput.closest('.sillydroid-host-color-control')?.toggleAttribute('hidden', settings.theme === 'default');
    }

    if (themeAccentCodeInput instanceof HTMLInputElement) {
        themeAccentCodeInput.value = settings.themeAccentColor;
        themeAccentCodeInput.toggleAttribute('aria-invalid', false);
    }

    if (themeSecondaryInput instanceof HTMLElement) {
        syncThemeColorPicker(themeSecondaryInput, settings.themeSecondaryColor);
        themeSecondaryInput.closest('.sillydroid-host-color-control')?.toggleAttribute('hidden', settings.theme === 'default');
    }

    if (themeSecondaryCodeInput instanceof HTMLInputElement) {
        themeSecondaryCodeInput.value = settings.themeSecondaryColor;
        themeSecondaryCodeInput.toggleAttribute('aria-invalid', false);
    }

    if (themeNotice instanceof HTMLElement) {
        themeNotice.toggleAttribute('hidden', settings.theme === 'default');
    }

    if (themePerformanceStatus instanceof HTMLElement) {
        const performanceProfile = resolveThemePerformanceProfile(settings, hostInfo);
        themePerformanceStatus.textContent = performanceProfile.reason;
    }

    if (versionSummary instanceof HTMLElement) {
        versionSummary.toggleAttribute('hidden', !hostCapabilities.showVersionSummary);
        versionSummary.textContent = formatVersionSummary(hostInfo);
    }

    applyThemeState();
}

function syncThemeColorControls() {
    const settings = getExtensionSettings();
    const themeAccentCodeInput = document.getElementById('sillydroid_android_host_theme_accent_code');
    const themeSecondaryCodeInput = document.getElementById('sillydroid_android_host_theme_secondary_code');

    syncThemeColorControlByRole('accent', settings.themeAccentColor);

    if (themeAccentCodeInput instanceof HTMLInputElement) {
        themeAccentCodeInput.value = settings.themeAccentColor;
        themeAccentCodeInput.toggleAttribute('aria-invalid', false);
    }

    syncThemeColorControlByRole('secondary', settings.themeSecondaryColor);

    if (themeSecondaryCodeInput instanceof HTMLInputElement) {
        themeSecondaryCodeInput.value = settings.themeSecondaryColor;
        themeSecondaryCodeInput.toggleAttribute('aria-invalid', false);
    }

    syncThemeColorSwatches();
}

function syncThemeColorControlByRole(colorRole, color, options = {}) {
    const normalizedRole = normalizeThemeColorRole(colorRole);
    const normalizedColor = normalizeThemeColor(color, getThemeColorDefaultByRole(normalizedRole));
    syncLiveThemeColorProperties(normalizedRole, normalizedColor, options);
    const shouldSyncChannels = options.syncChannels !== false;

    const colorControls = document.querySelectorAll(`.sillydroid-host-color-control[data-sillydroid-color-role="${normalizedRole}"]`);
    const colorPanels = document.querySelectorAll(`.sillydroid-host-color-panel[data-sillydroid-color-role="${normalizedRole}"]`);

    colorControls.forEach(colorControl => {
        if (!(colorControl instanceof HTMLElement)) {
            return;
        }

        colorControl.style.setProperty('--sillydroid-host-color-value', normalizedColor);

        const colorText = colorControl.querySelector('.sillydroid-host-color-value-text');
        if (colorText instanceof HTMLElement) {
            colorText.textContent = normalizedColor;
        }

        const colorTrigger = colorControl.querySelector('.sillydroid-host-color-trigger');
        if (colorTrigger instanceof HTMLElement) {
            colorTrigger.style.setProperty('--sillydroid-host-color-value', normalizedColor);
        }

        const triggerPreview = colorControl.querySelector('.sillydroid-host-color-preview');
        if (triggerPreview instanceof HTMLElement) {
            // 外层小圆球是当前颜色摘要；色板提升到菜单顶层后，不能再依赖父子 DOM 关系同步。
            triggerPreview.style.setProperty('--sillydroid-host-color-value', normalizedColor);
            setImportantColorBackground(triggerPreview, normalizedColor);
        }
    });

    colorPanels.forEach(colorPanel => {
        if (!(colorPanel instanceof HTMLElement)) {
            return;
        }

        colorPanel.style.setProperty('--sillydroid-host-color-value', normalizedColor);

        const codeInput = colorPanel.querySelector('.sillydroid-host-color-code');
        if (codeInput instanceof HTMLInputElement) {
            codeInput.value = normalizedColor;
            codeInput.toggleAttribute('aria-invalid', false);
        }

        const customPreview = colorPanel.querySelector('.sillydroid-host-custom-color-preview');
        if (customPreview instanceof HTMLElement) {
            customPreview.style.setProperty('--sillydroid-host-color-value', normalizedColor);
            setImportantColorBackground(customPreview, normalizedColor);
            customPreview.title = normalizedColor;
        }
    });

    if (shouldSyncChannels) {
        syncThemeColorChannelControls(normalizedRole, normalizedColor);
    } else {
        syncThemeColorChannelValueTexts(normalizedRole);
    }

    syncThemeColorSwatches();
}

function syncThemeColorPicker(picker, color) {
    if (!(picker instanceof HTMLElement)) {
        return;
    }

    const colorRole = normalizeThemeColorRole(picker.dataset.sillydroidColorRole);
    const normalizedColor = normalizeThemeColor(color, getThemeColorDefaultByRole(colorRole));
    picker.style.setProperty('--sillydroid-host-color-value', normalizedColor);
    setImportantColorBackground(picker, normalizedColor);
    picker.title = normalizedColor;
    syncThemeColorControlByRole(colorRole, normalizedColor);

    if (picker instanceof HTMLInputElement && picker.value.toLowerCase() !== normalizedColor) {
        picker.value = normalizedColor;
    }
}

function syncThemeColorSwatches() {
    const settings = getExtensionSettings();
    document.querySelectorAll('.sillydroid-host-color-swatch').forEach(button => {
        if (!(button instanceof HTMLButtonElement)) {
            return;
        }

        const colorRole = button.dataset.sillydroidColorRole;
        const currentColor = colorRole === 'secondary' ? settings.themeSecondaryColor : settings.themeAccentColor;
        const active = normalizeThemeColor(button.dataset.sillydroidColor, currentColor) === currentColor;
        button.classList.toggle('sillydroid-host-color-swatch-active', active);
        button.setAttribute('aria-pressed', String(active));
    });
}

function syncThemeColorChannelControls(colorRole, color) {
    const panel = getThemeColorPanel(colorRole) || getThemeColorControl(colorRole)?.querySelector('.sillydroid-host-color-panel');
    if (!(panel instanceof HTMLElement)) {
        return;
    }

    const hsl = hexToHsl(color);
    panel.querySelectorAll('.sillydroid-host-color-channel').forEach(input => {
        if (!(input instanceof HTMLInputElement)) {
            return;
        }

        const channel = input.dataset.sillydroidColorChannel;
        const value = channel === 's' ? hsl.s : channel === 'l' ? hsl.l : hsl.h;
        if (input.value !== String(value)) {
            input.value = String(value);
        }

        const valueText = input.closest('.sillydroid-host-color-channel-row')?.querySelector('.sillydroid-host-color-channel-value');
        if (valueText instanceof HTMLElement) {
            valueText.textContent = formatHslChannelValue(channel, value);
        }
    });
}

function syncThemeColorChannelValueTexts(colorRole) {
    const panel = getThemeColorPanel(colorRole) || getThemeColorControl(colorRole)?.querySelector('.sillydroid-host-color-panel');
    if (!(panel instanceof HTMLElement)) {
        return;
    }

    panel.querySelectorAll('.sillydroid-host-color-channel').forEach(input => {
        if (!(input instanceof HTMLInputElement)) {
            return;
        }

        const channel = input.dataset.sillydroidColorChannel;
        const normalizedValue = Number.parseInt(input.value, 10) || 0;
        const valueText = input.closest('.sillydroid-host-color-channel-row')?.querySelector('.sillydroid-host-color-channel-value');
        if (valueText instanceof HTMLElement) {
            valueText.textContent = formatHslChannelValue(channel, normalizedValue);
        }
    });
}

function readThemeColorFromChannels(colorRole) {
    const panel = getThemeColorPanel(colorRole) || getThemeColorControl(colorRole)?.querySelector('.sillydroid-host-color-panel');
    if (!(panel instanceof HTMLElement)) {
        return null;
    }

    const currentColor = colorRole === 'secondary'
        ? getExtensionSettings().themeSecondaryColor
        : getExtensionSettings().themeAccentColor;
    const values = hexToHsl(currentColor);
    panel.querySelectorAll('.sillydroid-host-color-channel').forEach(input => {
        if (!(input instanceof HTMLInputElement)) {
            return;
        }

        const channel = input.dataset.sillydroidColorChannel;
        if (channel === 'h' || channel === 's' || channel === 'l') {
            values[channel] = Number.parseInt(input.value, 10) || 0;
        }
    });

    return hslToHex(values);
}

function commitThemeColorChannelInput(input) {
    if (!(input instanceof HTMLInputElement)) {
        return;
    }

    const colorRole = input.dataset.sillydroidColorRole;
    const color = readThemeColorFromChannels(colorRole);
    if (color) {
        // HSL 滑杆拖动过程中不能从 HEX 反算整组通道；白/灰色会丢失 hue/saturation，导致其它滑杆跳回 0。
        setThemeColorByRole(colorRole, color, { syncChannels: false });
    }
}

function closeThemeColorPanels(exceptPanel = null) {
    document.querySelectorAll('.sillydroid-host-color-panel').forEach(panel => {
        if (!(panel instanceof HTMLElement) || panel === exceptPanel) {
            return;
        }

        panel.hidden = true;
        panel.style.removeProperty('--sillydroid-host-color-panel-top');
        panel.style.removeProperty('--sillydroid-host-color-panel-left');
        const originalParentId = panel.dataset.sillydroidOriginalParentId;
        const originalParent = originalParentId ? document.getElementById(originalParentId) : null;
        if (originalParent instanceof HTMLElement && panel.parentElement !== originalParent) {
            // 色板打开时会提升到 body 顶层，关闭必须归还原位，避免宿主设置面板重建时丢事件和样式状态。
            originalParent.appendChild(panel);
        }

        const control = getThemeColorControl(panel.dataset.sillydroidColorRole);
        const trigger = control?.querySelector('.sillydroid-host-color-trigger');
        if (trigger instanceof HTMLButtonElement) {
            trigger.setAttribute('aria-expanded', 'false');
        }
    });
}

function getThemeColorControl(colorRole) {
    return document.querySelector(`.sillydroid-host-color-control[data-sillydroid-color-role="${colorRole}"]`);
}

function getThemeColorPanel(colorRole) {
    return document.querySelector(`.sillydroid-host-color-panel[data-sillydroid-color-role="${colorRole}"]`);
}

function promoteThemeColorPanel(panel) {
    if (!(panel.parentElement instanceof HTMLElement)) {
        return;
    }

    const originalParent = panel.parentElement;
    if (!originalParent.id) {
        originalParent.id = `sillydroid_host_color_panel_parent_${panel.dataset.sillydroidColorRole || 'unknown'}`;
    }

    panel.dataset.sillydroidOriginalParentId = originalParent.id;
    if (panel.parentElement !== document.body) {
        // 色板按 viewport 定位，必须提升到 body；留在抽屉滚动容器内会叠加父级滚动/固定定位偏移。
        document.body.appendChild(panel);
    }
}

function positionThemeColorPanel(panel, trigger) {
    const gap = 6;
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
    const triggerRect = trigger.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const panelWidth = Math.min(panelRect.width || 260, Math.max(160, viewportWidth - gap * 2));
    const panelHeight = Math.min(panelRect.height || 180, Math.max(120, viewportHeight - gap * 2));
    const preferredTop = triggerRect.bottom + gap;
    const fallbackTop = triggerRect.top - panelHeight - gap;
    const top = preferredTop + panelHeight <= viewportHeight - gap ? preferredTop : Math.max(gap, fallbackTop);
    const left = Math.min(Math.max(gap, triggerRect.right - panelWidth), viewportWidth - panelWidth - gap);

    // 颜色面板是 viewport 浮层，不参与扩展页 flow；避免展开后被后续扩展分组挤到下面。
    panel.style.setProperty('--sillydroid-host-color-panel-top', `${Math.round(top)}px`);
    panel.style.setProperty('--sillydroid-host-color-panel-left', `${Math.round(left)}px`);
}

function toggleThemeColorPanel(colorRole) {
    const control = getThemeColorControl(colorRole);
    const panel = control?.querySelector('.sillydroid-host-color-panel') || getThemeColorPanel(colorRole);
    const trigger = control?.querySelector('.sillydroid-host-color-trigger');
    if (!(panel instanceof HTMLElement) || !(trigger instanceof HTMLButtonElement)) {
        return;
    }

    const shouldOpen = panel.hidden;
    closeThemeColorPanels(shouldOpen ? panel : null);
    panel.hidden = !shouldOpen;
    if (shouldOpen) {
        promoteThemeColorPanel(panel);
        bindThemeColorPanelIsolation(panel);
        positionThemeColorPanel(panel, trigger);
        requestAnimationFrame(() => {
            positionThemeColorPanel(panel, trigger);
        });
    }
    trigger.setAttribute('aria-expanded', String(shouldOpen));
}

function getAndroidMultipleSelect2Placeholder(select) {
    if (select.id === 'world_info') {
        return '未启用世界书，点这里选择。';
    }

    const labelText = select.closest('label, .range-block-range, .world_entry_form_control, .completion_prompt_manager_popup_entry_form_control')
        ?.textContent
        ?.trim()
        ?.replace(/\s+/g, ' ');

    if (select.name === 'characterFilter' || /绑定到角色或标签/.test(labelText || '')) {
        return '点这里选择角色或标签。';
    }

    if (select.name === 'triggers' || /触发器/.test(labelText || '')) {
        return '点这里选择触发器。';
    }

    return select.getAttribute('placeholder') || select.getAttribute('data-placeholder') || '点这里选择。';
}

function scheduleAndroidMultipleSelect2Restore(delay = 0) {
    if (!shouldUnifyAndroidMultipleSelect() || !isAndroidTouchEnvironment()) {
        return;
    }

    if (delay <= 0) {
        if (androidMultipleSelect2RestoreTimer !== null) {
            return;
        }

        androidMultipleSelect2RestoreTimer = window.setTimeout(() => {
            androidMultipleSelect2RestoreTimer = null;
            ensureAndroidMultipleSelect2();
        }, 0);
        return;
    }

    window.setTimeout(ensureAndroidMultipleSelect2, delay);
}

function restoreAndroidMultipleSelect2BeforeNativeSelect(event) {
    if (!(event.target instanceof HTMLSelectElement) || !event.target.multiple) {
        return;
    }

    // 在原生 select[multiple] 打开前同步恢复 Select2，避免 Android WebView 先弹出系统多选/输入焦点。
    ensureAndroidMultipleSelect2();
}

function destroyAndroidMultipleSelect2() {
    const $ = globalThis.jQuery || globalThis.$;
    if (!$?.fn?.select2) {
        return;
    }

    document.querySelectorAll('select[multiple][data-sillydroid-multiple-select2="true"]').forEach(select => {
        if (!(select instanceof HTMLSelectElement)) {
            return;
        }

        const $select = $(select);
        if ($select.data('select2')) {
            $select.select2('destroy');
        } else {
            resetStaleSelect2DomState(select);
        }
        $select.off('.sillydroidNoKeyboard');
        androidMultipleSelect2NoKeyboardBoundSelects.delete(select);
        delete select.dataset.sillydroidMultipleSelect2;
    });

    resetAndroidMultipleSelect2NoKeyboardDecorations();
}

function isSelectInteractable(select) {
    if (!(select instanceof HTMLSelectElement) || !select.isConnected) {
        return false;
    }

    // 上游会保留隐藏模板/旧弹窗节点；这些节点的 select 自身可能有 options，但父链不可见。
    // 只跳过完全不可交互的模板，仍保持“全局多选统一”覆盖所有真实可见的 select[multiple]。
    if (select.closest('[hidden], template, .template_element, .displayNone, .displaynone')) {
        return false;
    }

    const style = getComputedStyle(select);
    if (style.display === 'none' || style.visibility === 'hidden') {
        return false;
    }

    let element = select.parentElement;
    while (element && element !== document.body) {
        const elementStyle = getComputedStyle(element);
        if (elementStyle.display === 'none' || elementStyle.visibility === 'hidden') {
            return false;
        }
        element = element.parentElement;
    }

    return true;
}

function isSelect2Container(element) {
    return element instanceof HTMLElement && element.classList.contains('select2-container');
}

function getAdjacentSelect2Containers(select) {
    const containers = [];
    let element = select.nextElementSibling;
    while (isSelect2Container(element)) {
        containers.push(element);
        element = element.nextElementSibling;
    }
    return containers;
}

function cleanupAdjacentSelect2Containers(select, preferredContainer = null) {
    const containers = getAdjacentSelect2Containers(select);
    if (containers.length <= 1) {
        return;
    }

    // Select2 的视觉容器应只紧跟原 select 保留一个；附加世界书弹窗会重建节点，
    // 若重复初始化留下相邻容器，这里只移除多余外壳，不碰原 select 的 value 和事件绑定。
    const containerToKeep = preferredContainer && containers.includes(preferredContainer)
        ? preferredContainer
        : containers[0];
    containers.forEach(container => {
        if (container !== containerToKeep) {
            container.remove();
        }
    });
}

function removeAdjacentSelect2Containers(select) {
    getAdjacentSelect2Containers(select).forEach(container => {
        container.remove();
    });
}

function hasStaleSelect2DomState(select) {
    return select.classList.contains('select2-hidden-accessible') || getAdjacentSelect2Containers(select).length > 0;
}

function resetStaleSelect2DomState(select) {
    removeAdjacentSelect2Containers(select);
    select.classList.remove('select2-hidden-accessible');
    select.removeAttribute('aria-hidden');
    select.removeAttribute('data-select2-id');
    select.removeAttribute('tabindex');
}

function isAndroidMultipleSelect2NoKeyboardActive(field) {
    return shouldUnifyAndroidMultipleSelect()
        && isAndroidTouchEnvironment()
        && field.closest('.sillydroid-multiple-select2-no-keyboard');
}

function disableAndroidMultipleSelect2SearchField(field) {
    if (!(field instanceof HTMLInputElement) && !(field instanceof HTMLTextAreaElement)) {
        return;
    }

    // Android 统一多选只承担选项选择，不承担文本搜索；Select2 内置搜索框不能弹出软键盘或显示输入光标。
    field.readOnly = true;
    field.inputMode = 'none';
    field.setAttribute('readonly', 'readonly');
    field.setAttribute('inputmode', 'none');
    field.setAttribute('autocomplete', 'off');
    field.setAttribute('autocapitalize', 'off');
    field.setAttribute('spellcheck', 'false');
    field.style.caretColor = 'transparent';

    if (field.dataset.sillydroidNoKeyboardBound === 'true') {
        return;
    }

    field.dataset.sillydroidNoKeyboardBound = 'true';
    field.addEventListener('beforeinput', event => {
        if (isAndroidMultipleSelect2NoKeyboardActive(field)) {
            event.preventDefault();
        }
    }, true);
    field.addEventListener('input', () => {
        if (isAndroidMultipleSelect2NoKeyboardActive(field)) {
            field.value = '';
        }
    }, true);
}

function resetAndroidMultipleSelect2SearchField(field) {
    if (!(field instanceof HTMLInputElement) && !(field instanceof HTMLTextAreaElement)) {
        return;
    }

    field.readOnly = false;
    field.removeAttribute('readonly');
    field.removeAttribute('inputmode');
    field.removeAttribute('autocomplete');
    field.removeAttribute('autocapitalize');
    field.removeAttribute('spellcheck');
    field.style.removeProperty('caret-color');
}

function resetAndroidMultipleSelect2NoKeyboardDecorations() {
    document.querySelectorAll('.sillydroid-multiple-select2-no-keyboard').forEach(container => {
        container.querySelectorAll('.select2-search__field').forEach(resetAndroidMultipleSelect2SearchField);
        container.classList.remove('sillydroid-multiple-select2-no-keyboard');
    });
}

function applyAndroidMultipleSelect2NoKeyboard(select, select2Instance = null) {
    const $ = globalThis.jQuery || globalThis.$;
    const resolvedSelect2Instance = select2Instance || $?.(select).data('select2');
    const container = resolvedSelect2Instance?.$container?.[0] || getAdjacentSelect2Containers(select)[0];

    if (container instanceof HTMLElement) {
        container.classList.add('sillydroid-multiple-select2-no-keyboard');
        container.querySelectorAll('.select2-search__field').forEach(disableAndroidMultipleSelect2SearchField);
    }

    document.querySelectorAll('.select2-container--open .select2-search__field').forEach(disableAndroidMultipleSelect2SearchField);

    if (!$ || androidMultipleSelect2NoKeyboardBoundSelects.has(select)) {
        return;
    }

    androidMultipleSelect2NoKeyboardBoundSelects.add(select);
    $(select).on('select2:opening.sillydroidNoKeyboard select2:open.sillydroidNoKeyboard', () => {
        window.setTimeout(() => {
            applyAndroidMultipleSelect2NoKeyboard(select);
        }, 0);
        window.setTimeout(() => {
            applyAndroidMultipleSelect2NoKeyboard(select);
        }, 80);
    });
}

function syncAndroidMultipleSelect2State(select, select2Instance = null, options = {}) {
    cleanupAdjacentSelect2Containers(select, select2Instance?.$container?.[0]);
    if (options.managedByHost === true) {
        select.dataset.sillydroidMultipleSelect2 = 'true';
    }
    applyAndroidMultipleSelect2NoKeyboard(select, select2Instance);
}

function getAndroidMultipleSelect2Options(select) {
    return {
        width: '100%',
        placeholder: getAndroidMultipleSelect2Placeholder(select),
        allowClear: true,
        closeOnSelect: false,
        minimumResultsForSearch: Infinity,
        dropdownParent: (globalThis.jQuery || globalThis.$)(getAndroidMultipleSelect2DropdownParent(select)),
    };
}

function getAndroidMultipleSelect2DropdownParent(select) {
    return select.closest('.popup, .popup-content, .drawer-content, .inline-drawer-content') || document.body;
}

function ensureAndroidMultipleSelect2ForSelect(select, $) {
    if (!(select instanceof HTMLSelectElement) || !isSelectInteractable(select)) {
        return;
    }

    const $select = $(select);
    const select2Instance = $select.data('select2');
    if (select2Instance) {
        syncAndroidMultipleSelect2State(select, select2Instance);
        return;
    }

    if (hasStaleSelect2DomState(select)) {
        // 没有 Select2 实例但仍带隐藏 class/相邻容器时，这是弹窗重建或重复初始化留下的残留外壳。
        // 清理后仍在同一个原 select 上初始化，保留 selectedOptions 和上游绑定在 select 上的事件。
        resetStaleSelect2DomState(select);
    }

    // 上游移动端会跳过部分 multiple select 的 Select2 初始化；Android WebView 原生多选会变成黑白列表。
    // 只在原 select 上挂 Select2，不替换业务节点、不维护并行值；值和事件仍由 Select2/上游原链路处理。
    $select.select2(getAndroidMultipleSelect2Options(select));
    syncAndroidMultipleSelect2State(select, $select.data('select2'), { managedByHost: true });
}

function ensureAndroidMultipleSelect2() {
    if (!shouldUnifyAndroidMultipleSelect() || !isAndroidTouchEnvironment()) {
        return;
    }

    const $ = globalThis.jQuery || globalThis.$;
    if (!$?.fn?.select2) {
        return;
    }

    document.querySelectorAll('select[multiple]').forEach(select => {
        ensureAndroidMultipleSelect2ForSelect(select, $);
    });
}


// ── 世界书条目编辑框：移动端精简顶栏 + 单行窄折叠栏（位置/顺序/深度/触发/逻辑/可选过滤）+ 底部一排三抽屉 ──
// 1. 顶栏：条目开关加大、头部展开/收起按钮居中且加宽；第 2 行仅留条目名称独立全宽；
// 2. WIEnteryHeaderControls（位置/顺序/深度/触发%）在未展开时通过 CSS 隐藏；展开条目时与「逻辑/可选过滤器」
//    一起收进「主要关键字」正下方的一条紧凑单行折叠栏（默认折叠，点击展开，收起条目抽屉前自动归位保护节点）；
// 3. 底部三个折叠项（「开关递归」「高级过滤」「匹配来源」）排成同一排 3 个抽屉按钮，点击哪个就在下方展开哪个。
const worldBookLayoutObserverId = 'sillydroidWorldBookLayoutObserved';

function createWorldBookTabBar(tabsSpec) {
    const container = document.createElement('div');
    container.className = 'sillydroid-host-wb-tabs';

    const bar = document.createElement('div');
    bar.className = 'sillydroid-host-wb-tab-bar';
    bar.setAttribute('role', 'tablist');

    const panelsWrap = document.createElement('div');
    panelsWrap.className = 'sillydroid-host-wb-tab-panels';

    let activeKey = null;
    const entries = new Map();

    const setActive = nextKey => {
        activeKey = activeKey === nextKey ? null : nextKey;
        for (const [key, entry] of entries.entries()) {
            const isOpen = key === activeKey;
            entry.btn.classList.toggle('is-active', isOpen);
            entry.btn.setAttribute('aria-expanded', String(isOpen));
            entry.icon.className = `fa-solid ${isOpen ? 'fa-chevron-up' : 'fa-chevron-down'} sillydroid-host-wb-tab-chevron`;
            entry.panel.style.display = isOpen ? 'flex' : 'none';
        }
        panelsWrap.style.display = activeKey ? 'block' : 'none';
    };

    for (const spec of tabsSpec) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sillydroid-host-wb-tab-btn';
        btn.dataset.wbTab = spec.key;
        btn.setAttribute('aria-expanded', 'false');

        const titleSpan = document.createElement('span');
        titleSpan.className = 'sillydroid-host-wb-tab-label';
        titleSpan.textContent = spec.title;

        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-chevron-down sillydroid-host-wb-tab-chevron';
        icon.setAttribute('aria-hidden', 'true');

        btn.append(titleSpan, icon);

        const panel = document.createElement('div');
        panel.className = `sillydroid-host-wb-tab-panel sillydroid-host-wb-tab-panel--${spec.key}`;
        panel.style.display = 'none';
        for (const node of spec.nodes) {
            panel.append(node);
        }

        btn.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            setActive(spec.key);
        });

        bar.append(btn);
        panelsWrap.append(panel);
        entries.set(spec.key, { btn, icon, panel });
    }

    panelsWrap.style.display = 'none';
    container.append(bar, panelsWrap);
    return container;
}

function createWorldBookMetaFold({ headerControls, logicCtrl, keySecondaryCtrl, entryEl }) {
    const fold = document.createElement('div');
    fold.className = 'sillydroid-host-wb-meta-fold';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'sillydroid-host-wb-meta-toggle';
    toggleBtn.setAttribute('aria-expanded', 'false');

    const leftText = document.createElement('span');
    leftText.className = 'sillydroid-host-wb-meta-title';
    leftText.textContent = '位置 · 顺序 · 深度 · 触发 · 逻辑过滤';

    const rightWrap = document.createElement('span');
    rightWrap.className = 'sillydroid-host-wb-meta-right';

    const summarySpan = document.createElement('span');
    summarySpan.className = 'sillydroid-host-wb-meta-summary';

    const chevron = document.createElement('i');
    chevron.className = 'fa-solid fa-chevron-down sillydroid-host-wb-meta-chevron';
    chevron.setAttribute('aria-hidden', 'true');

    rightWrap.append(summarySpan, chevron);
    toggleBtn.append(leftText, rightWrap);

    const body = document.createElement('div');
    body.className = 'sillydroid-host-wb-meta-body';
    body.style.display = 'none';

    if (headerControls) {
        headerControls.classList.add('sillydroid-host-wb-meta-pos-row');
        body.append(headerControls);
    }

    if (logicCtrl || keySecondaryCtrl) {
        const logicRow = document.createElement('div');
        logicRow.className = 'sillydroid-host-wb-meta-logic-row';
        if (logicCtrl) logicRow.append(logicCtrl);
        if (keySecondaryCtrl) logicRow.append(keySecondaryCtrl);
        body.append(logicRow);
    }

    const updateSummary = () => {
        if (!entryEl) return;
        const posSel = entryEl.querySelector('select[name="position"]');
        const ordInp = entryEl.querySelector('input[name="order"]');
        const posText = posSel?.selectedOptions?.[0]?.textContent?.trim()?.replace(/\s+/g, '') || '';
        const shortPos = posText.length > 8 ? posText.slice(0, 8) + '…' : posText;
        const ordText = ordInp?.value !== undefined && ordInp?.value !== '' ? `#${ordInp.value}` : '';
        summarySpan.textContent = [shortPos, ordText].filter(Boolean).join(' ');
    };

    updateSummary();
    window.setTimeout(updateSummary, 120);
    body.addEventListener('input', updateSummary);
    body.addEventListener('change', updateSummary);

    let open = false;
    toggleBtn.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        open = !open;
        fold.classList.toggle('is-open', open);
        toggleBtn.setAttribute('aria-expanded', String(open));
        chevron.className = `fa-solid ${open ? 'fa-chevron-up' : 'fa-chevron-down'} sillydroid-host-wb-meta-chevron`;
        body.style.display = open ? 'flex' : 'none';
    });

    fold.append(toggleBtn, body);
    return fold;
}

function restoreHeaderControlsToHeader(entryEl) {
    if (!(entryEl instanceof HTMLElement)) return;
    const headerControls = entryEl.querySelector('.WIEnteryHeaderControls');
    const titleStatus = entryEl.querySelector('.WIEntryTitleAndStatus');
    if (headerControls && titleStatus && titleStatus.parentElement && headerControls.parentElement !== titleStatus.parentElement) {
        headerControls.classList.remove('sillydroid-host-wb-meta-pos-row');
        titleStatus.after(headerControls);
    }
}

function organizeWorldBookEntryEdit(editEl) {
    if (!(editEl instanceof HTMLElement)) return;
    if (editEl.closest('#entry_edit_template')) return;
    if (!window.matchMedia('(max-width: 800px)').matches) return;

    const entryEl = editEl.closest('.world_entry');
    if (editEl.dataset.sillydroidWbOrganized === 'true') {
        // 若条目收起后再次点开（未触发 clearEntryList 销毁），确保 headerControls 重新迁回折叠栏内
        const metaBody = editEl.querySelector('.sillydroid-host-wb-meta-body');
        const headerControls = entryEl?.querySelector('.inline-drawer-header .WIEnteryHeaderControls');
        if (metaBody && headerControls) {
            headerControls.classList.add('sillydroid-host-wb-meta-pos-row');
            metaBody.prepend(headerControls);
        }
        return;
    }

    const row0 = editEl.querySelector(':scope > .flex-container');
    const keywordsBlock = editEl.querySelector('[name="keywordsAndLogicBlock"]');
    const overridesBlock = editEl.querySelector('[name="perEntryOverridesBlock"]');
    const contentBlock = editEl.querySelector('[name="contentAndCharFilterBlock"]');
    const commentContainer = editEl.querySelector('.commentContainer');
    const bottomControls = editEl.querySelector('[name="WIEntryBottomControls"]');
    const extraRows = Array.from(editEl.querySelectorAll(':scope > .flex-container.flexGap10'));
    const additionalDrawer = editEl.querySelector(':scope > .inline-drawer:not(.sillydroid-host-wb-drawer)');

    if (!row0 || !contentBlock) {
        return;
    }

    editEl.dataset.sillydroidWbOrganized = 'true';

    // 1) 提取顶栏的「位置 / 顺序 / 深度 / 触发%」与关键字块的「逻辑 + 可选过滤器」，合并进一条紧凑单行折叠栏
    const headerControls = entryEl?.querySelector('.WIEnteryHeaderControls') || null;
    const keyPrimaryCtrl = keywordsBlock?.querySelector('.keyprimary') || null;
    const logicCtrl = keywordsBlock?.querySelector('select[name="entryLogicType"]')?.closest('.world_entry_form_control') || null;
    const keySecondaryCtrl = keywordsBlock?.querySelector('.keysecondary') || null;

    if (headerControls || logicCtrl || keySecondaryCtrl) {
        const metaFold = createWorldBookMetaFold({
            headerControls,
            logicCtrl,
            keySecondaryCtrl,
            entryEl,
        });
        row0.prepend(metaFold);
    }

    // 2) 把正文标题上方的 4 个递归复选框容器抽出来，正文上方只留清爽的「内容 [⛶] + (Tokens/UID)」
    const recursionBox = contentBlock.querySelector('label > small > span.flex-container > div.flex-container');

    // 3) 核心区 row0：单行窄折叠栏 -> 主要关键字 -> 内容正文 -> 备忘录
    const metaFoldEl = row0.querySelector(':scope > .sillydroid-host-wb-meta-fold');
    if (keywordsBlock) {
        if (metaFoldEl) {
            metaFoldEl.after(keywordsBlock);
        } else if (keywordsBlock.parentElement !== row0) {
            row0.prepend(keywordsBlock);
        }
    }
    if (contentBlock && keywordsBlock) {
        keywordsBlock.after(contentBlock);
    }
    if (commentContainer) {
        contentBlock.after(commentContainer);
    }

    // 4) 底部一排三个并列抽屉：点开哪个在正下方展开哪个
    const tabsSpec = [];

    const switchNodes = [];
    if (bottomControls) {
        bottomControls.classList.add('sillydroid-host-wb-bottom-controls');
        switchNodes.push(bottomControls);
    }
    if (recursionBox) {
        recursionBox.classList.add('sillydroid-host-wb-recursion-grid');
        switchNodes.push(recursionBox);
    }
    if (switchNodes.length > 0) {
        tabsSpec.push({ key: 'switches', title: '开关递归', nodes: switchNodes });
    }

    const advancedNodes = [];
    if (overridesBlock) {
        advancedNodes.push(overridesBlock);
    }
    for (const row of extraRows) {
        advancedNodes.push(row);
    }
    if (advancedNodes.length > 0) {
        tabsSpec.push({ key: 'advanced', title: '高级过滤', nodes: advancedNodes });
    }

    if (additionalDrawer) {
        const additionalContent = additionalDrawer.querySelector(':scope > .inline-drawer-content');
        if (additionalContent instanceof HTMLElement) {
            additionalContent.style.display = '';
            additionalContent.classList.add('sillydroid-host-wb-sources-grid');
            tabsSpec.push({ key: 'sources', title: '匹配来源', nodes: [additionalContent] });
            additionalDrawer.remove();
        }
    }

    if (tabsSpec.length > 0) {
        const tabBar = createWorldBookTabBar(tabsSpec);
        editEl.append(tabBar);
    }
}

function organizeAllWorldBookEntryEdits() {
    document.querySelectorAll('#world_popup .world_entry_edit').forEach(organizeWorldBookEntryEdit);
}

function observeWorldBookEntryEdit() {
    if (document.documentElement.dataset[worldBookLayoutObserverId]) {
        organizeAllWorldBookEntryEdits();
        return;
    }

    if (!document.body) {
        window.setTimeout(observeWorldBookEntryEdit, 100);
        return;
    }

    document.documentElement.dataset[worldBookLayoutObserverId] = 'true';

    const tryOrganize = node => {
        if (!(node instanceof Element)) return;
        if (node.matches('.world_entry_edit')) {
            organizeWorldBookEntryEdit(node);
            return;
        }
        node.querySelectorAll('.world_entry_edit').forEach(organizeWorldBookEntryEdit);
    };

    const observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
                tryOrganize(node);
            }
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    document.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        const toggleEl = target?.closest('#world_popup .world_entry .inline-drawer-toggle');
        if (!toggleEl) return;

        const entryEl = toggleEl.closest('.world_entry');
        const outlet = entryEl?.querySelector('.inline-drawer-outlet');
        const isCurrentlyOpen = outlet instanceof HTMLElement && window.getComputedStyle(outlet).display !== 'none';

        if (isCurrentlyOpen && entryEl) {
            // 即将收起条目：先把 WIEnteryHeaderControls 归位回顶栏（CSS 在顶栏下隐藏它），
            // 防止 ST 延时 clearEntryList(editOutlet) 把位置/顺序/深度/触发节点一起清空销毁！
            restoreHeaderControlsToHeader(entryEl);
        } else {
            window.requestAnimationFrame(organizeAllWorldBookEntryEdits);
            window.setTimeout(organizeAllWorldBookEntryEdits, 60);
        }
    }, true);

    organizeAllWorldBookEntryEdits();
}

function observeAndroidMultipleSelect2() {
    if (!shouldUnifyAndroidMultipleSelect() || !isAndroidTouchEnvironment() || document.documentElement.dataset[worldInfoSelect2ObserverId]) {
        return;
    }

    if (!document.body) {
        window.setTimeout(observeAndroidMultipleSelect2, 100);
        return;
    }

    document.documentElement.dataset[worldInfoSelect2ObserverId] = 'true';
    const observer = new MutationObserver(mutations => {
        if (mutations.some(mutation => mutation.type === 'childList' || mutation.type === 'attributes')) {
            scheduleAndroidMultipleSelect2Restore();
        }
    });

    // 多选控件会随抽屉/弹窗重建；一个观察器集中恢复 Android 上被上游移动端跳过的 Select2。
    // 部分上游界面先保留隐藏节点，再通过 class/style/hidden 切到可见；属性变化也必须触发恢复。
    observer.observe(document.body, {
        attributes: true,
        childList: true,
        attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'open'],
        subtree: true,
    });

    document.addEventListener('pointerdown', restoreAndroidMultipleSelect2BeforeNativeSelect, true);
    document.addEventListener('touchstart', restoreAndroidMultipleSelect2BeforeNativeSelect, true);

    document.addEventListener('pointerup', () => {
        scheduleAndroidMultipleSelect2Restore(80);
        scheduleAndroidMultipleSelect2Restore(260);
    }, true);

    document.addEventListener('focusin', event => {
        if (event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement) {
            scheduleAndroidMultipleSelect2Restore(80);
        }
    }, true);

    ensureAndroidMultipleSelect2();
}

function bindSettingsPanelEvents() {
    const bubbleToggle = document.getElementById('sillydroid_android_host_floating_bubble');
    const pullRefreshToggle = document.getElementById('sillydroid_android_host_pull_refresh');
    const compactChatToggle = document.getElementById('sillydroid_android_host_compact_chat');
    const unifyMultipleSelectToggle = document.getElementById('sillydroid_android_host_unify_multiple_select');
    const liteShellToggle = document.getElementById('sillydroid_android_host_lite_shell');
    const notificationToggle = document.getElementById('sillydroid_android_host_notification');
    const soundNotificationToggle = document.getElementById('sillydroid_android_host_sound_notification');
    const themeSelect = document.getElementById('sillydroid_android_host_theme');
    const themeModeSelect = document.getElementById('sillydroid_android_host_theme_mode');
    const themePerformanceSelect = document.getElementById('sillydroid_android_host_theme_performance');
    const themeAccentInput = document.getElementById('sillydroid_android_host_theme_accent');
    const themeAccentCodeInput = document.getElementById('sillydroid_android_host_theme_accent_code');
    const themeSecondaryInput = document.getElementById('sillydroid_android_host_theme_secondary');
    const themeSecondaryCodeInput = document.getElementById('sillydroid_android_host_theme_secondary_code');
    const colorTriggerButtons = document.querySelectorAll('.sillydroid-host-color-trigger');
    const colorSwatchButtons = document.querySelectorAll('.sillydroid-host-color-swatch');
    const colorChannelInputs = document.querySelectorAll('.sillydroid-host-color-channel');
    const openSettingsButton = document.getElementById('sillydroid_android_host_open_settings');
    const openCurrentPageInBrowserButton = document.getElementById('sillydroid_android_host_open_current_page_in_browser');
    const reloadButton = document.getElementById('sillydroid_android_host_reload_tavern');
    const versionButton = document.getElementById('sillydroid_android_host_version_info');

    if (bubbleToggle instanceof HTMLInputElement && !bubbleToggle.dataset.sillydroidBound) {
        bubbleToggle.dataset.sillydroidBound = 'true';
        bubbleToggle.addEventListener('change', async () => {
            const result = await setFloatingBubbleEnabled(bubbleToggle.checked);
            if (!result.updated) {
                bubbleToggle.checked = resolveHostManagedSwitchState(getHostVersionInfo()).floatingBubbleEnabled;
            }
        });
    }

    if (pullRefreshToggle instanceof HTMLInputElement && !pullRefreshToggle.dataset.sillydroidBound) {
        pullRefreshToggle.dataset.sillydroidBound = 'true';
        pullRefreshToggle.addEventListener('change', async () => {
            const result = await setWebViewPullRefreshEnabled(pullRefreshToggle.checked);
            if (!result.updated) {
                pullRefreshToggle.checked = resolveHostManagedSwitchState(getHostVersionInfo()).pullRefreshEnabled;
            }
        });
    }

    if (notificationToggle instanceof HTMLInputElement && !notificationToggle.dataset.sillydroidBound) {
        notificationToggle.dataset.sillydroidBound = 'true';
        notificationToggle.addEventListener('change', async () => {
            const result = await setNotificationPushEnabled(notificationToggle.checked);
            if (!result.updated) {
                notificationToggle.checked = getExtensionSettings().enableNotification === true;
            }
        });
    }

    if (soundNotificationToggle instanceof HTMLInputElement && !soundNotificationToggle.dataset.sillydroidBound) {
        soundNotificationToggle.dataset.sillydroidBound = 'true';
        soundNotificationToggle.addEventListener('change', async () => {
            const result = await setSoundNotificationEnabled(soundNotificationToggle.checked);
            if (!result.updated) {
                soundNotificationToggle.checked = getExtensionSettings().enableSoundNotification === true;
            }
        });
    }

    if (compactChatToggle instanceof HTMLInputElement && !compactChatToggle.dataset.sillydroidBound) {
        compactChatToggle.dataset.sillydroidBound = 'true';
        compactChatToggle.addEventListener('change', () => {
            setCompactChatLayoutEnabled(compactChatToggle.checked);
        });
    }

    if (unifyMultipleSelectToggle instanceof HTMLInputElement && !unifyMultipleSelectToggle.dataset.sillydroidBound) {
        unifyMultipleSelectToggle.dataset.sillydroidBound = 'true';
        unifyMultipleSelectToggle.addEventListener('change', () => {
            setUnifyAndroidMultipleSelectEnabled(unifyMultipleSelectToggle.checked);
        });
    }

    if (liteShellToggle instanceof HTMLInputElement && !liteShellToggle.dataset.sillydroidBound) {
        liteShellToggle.dataset.sillydroidBound = 'true';
        liteShellToggle.addEventListener('change', () => {
            setLiteShellEnabled(liteShellToggle.checked);
        });
    }

    if (themeSelect instanceof HTMLSelectElement && !themeSelect.dataset.sillydroidBound) {
        themeSelect.dataset.sillydroidBound = 'true';
        themeSelect.addEventListener('change', () => {
            setTheme(themeSelect.value);
        });
    }

    document.querySelectorAll('.sillydroid-host-color-panel').forEach(bindThemeColorPanelIsolation);

    if (themeModeSelect instanceof HTMLSelectElement && !themeModeSelect.dataset.sillydroidBound) {
        themeModeSelect.dataset.sillydroidBound = 'true';
        themeModeSelect.addEventListener('change', () => {
            setThemeMode(themeModeSelect.value);
        });
    }

    if (themePerformanceSelect instanceof HTMLSelectElement && !themePerformanceSelect.dataset.sillydroidBound) {
        themePerformanceSelect.dataset.sillydroidBound = 'true';
        themePerformanceSelect.addEventListener('change', () => {
            setThemePerformanceMode(themePerformanceSelect.value);
        });
    }

    if (themeAccentInput instanceof HTMLButtonElement && !themeAccentInput.dataset.sillydroidBound) {
        themeAccentInput.dataset.sillydroidBound = 'true';
        themeAccentInput.addEventListener('click', () => {
            themeAccentInput.closest('.sillydroid-host-color-panel')?.querySelector('.sillydroid-host-color-channel')?.focus();
        });
    }

    if (themeAccentCodeInput instanceof HTMLInputElement && !themeAccentCodeInput.dataset.sillydroidBound) {
        themeAccentCodeInput.dataset.sillydroidBound = 'true';
        themeAccentCodeInput.addEventListener('input', () => {
            const color = themeAccentCodeInput.value.trim();
            if (!themeColorPattern.test(color)) {
                themeAccentCodeInput.toggleAttribute('aria-invalid', true);
                return;
            }

            setThemeAccentColor(color);
        });
        themeAccentCodeInput.addEventListener('change', () => {
            const color = themeAccentCodeInput.value.trim();
            if (!themeColorPattern.test(color)) {
                syncThemeColorControls();
                toastr.warning('颜色请输入 #RRGGBB 格式。', popupTitle);
            }
        });
    }

    if (themeSecondaryInput instanceof HTMLButtonElement && !themeSecondaryInput.dataset.sillydroidBound) {
        themeSecondaryInput.dataset.sillydroidBound = 'true';
        themeSecondaryInput.addEventListener('click', () => {
            themeSecondaryInput.closest('.sillydroid-host-color-panel')?.querySelector('.sillydroid-host-color-channel')?.focus();
        });
    }

    if (themeSecondaryCodeInput instanceof HTMLInputElement && !themeSecondaryCodeInput.dataset.sillydroidBound) {
        themeSecondaryCodeInput.dataset.sillydroidBound = 'true';
        themeSecondaryCodeInput.addEventListener('input', () => {
            const color = themeSecondaryCodeInput.value.trim();
            if (!themeColorPattern.test(color)) {
                themeSecondaryCodeInput.toggleAttribute('aria-invalid', true);
                return;
            }

            setThemeSecondaryColor(color);
        });
        themeSecondaryCodeInput.addEventListener('change', () => {
            const color = themeSecondaryCodeInput.value.trim();
            if (!themeColorPattern.test(color)) {
                syncThemeColorControls();
                toastr.warning('颜色请输入 #RRGGBB 格式。', popupTitle);
            }
        });
    }

    colorTriggerButtons.forEach(button => {
        if (!(button instanceof HTMLButtonElement) || button.dataset.sillydroidBound) {
            return;
        }

        button.dataset.sillydroidBound = 'true';
        button.addEventListener('click', event => {
            event.stopPropagation();
            toggleThemeColorPanel(button.dataset.sillydroidColorRole);
        });
    });

    colorSwatchButtons.forEach(button => {
        if (!(button instanceof HTMLButtonElement) || button.dataset.sillydroidBound) {
            return;
        }

        button.dataset.sillydroidBound = 'true';
        button.addEventListener('click', () => {
            const color = button.dataset.sillydroidColor;
            if (button.dataset.sillydroidColorRole === 'secondary') {
                setThemeSecondaryColor(color);
                closeThemeColorPanels();
                return;
            }

            setThemeAccentColor(color);
            closeThemeColorPanels();
        });
    });

    colorChannelInputs.forEach(input => {
        if (!(input instanceof HTMLInputElement) || input.dataset.sillydroidBound) {
            return;
        }

        input.dataset.sillydroidBound = 'true';
        input.addEventListener('input', () => {
            const colorRole = input.dataset.sillydroidColorRole;
            const color = readThemeColorFromChannels(colorRole);
            if (color) {
                // 拖动时实时更新主题变量和系统栏，但不写设置；松手 change 再持久化，避免 WebView 连续重绘/保存造成闪烁。
                setThemeColorByRole(colorRole, color, {
                    persist: false,
                    persistStartupState: false,
                    syncChannels: false,
                });
            }
        });
        input.addEventListener('change', () => {
            commitThemeColorChannelInput(input);
        });
        input.addEventListener('pointerup', () => {
            commitThemeColorChannelInput(input);
        });
        input.addEventListener('touchend', () => {
            commitThemeColorChannelInput(input);
        });
        input.addEventListener('keyup', event => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Home' || event.key === 'End') {
                commitThemeColorChannelInput(input);
            }
        });
    });

    if (!document.documentElement.dataset.sillydroidThemeColorPanelBound) {
        document.documentElement.dataset.sillydroidThemeColorPanelBound = 'true';
        document.addEventListener('pointerdown', event => {
            if (event.target instanceof Element && event.target.closest('.sillydroid-host-color-control, .sillydroid-host-color-panel')) {
                return;
            }

            closeThemeColorPanels();
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                closeThemeColorPanels();
            }
        });
    }

    if (openSettingsButton instanceof HTMLButtonElement && !openSettingsButton.dataset.sillydroidBound) {
        openSettingsButton.dataset.sillydroidBound = 'true';
        openSettingsButton.addEventListener('click', () => {
            void openSettingsCommand();
        });
    }

    if (openCurrentPageInBrowserButton instanceof HTMLButtonElement && !openCurrentPageInBrowserButton.dataset.sillydroidBound) {
        openCurrentPageInBrowserButton.dataset.sillydroidBound = 'true';
        // “在浏览器中打开”必须走宿主桥复用当前 WebView URL，避免 Web 侧自己拼首页地址后把当前路由丢掉。
        openCurrentPageInBrowserButton.addEventListener('click', () => {
            void openCurrentPageInBrowserCommand();
        });
    }

    if (reloadButton instanceof HTMLButtonElement && !reloadButton.dataset.sillydroidBound) {
        reloadButton.dataset.sillydroidBound = 'true';
        reloadButton.addEventListener('click', () => {
            void reloadTavernCommand();
        });
    }

    if (versionButton instanceof HTMLButtonElement && !versionButton.dataset.sillydroidBound) {
        versionButton.dataset.sillydroidBound = 'true';
        versionButton.addEventListener('click', openVersionPopup);
    }
}

async function ensureSettingsPanel() {
    const root = document.getElementById('extensions_settings') || document.getElementById('extensions_settings2');
    if (!(root instanceof HTMLElement)) {
        window.setTimeout(ensureSettingsPanel, 500);
        return;
    }

    const existingPanel = document.getElementById(settingsPanelId);
    if (existingPanel) {
        // 如果 panel 已存在但不在正确容器内，移回来，避免酒馆扩展页重渲染后丢失宿主入口。
        if (!root.contains(existingPanel)) {
            root.appendChild(existingPanel);
        }
        syncSettingsPanel();
        bindSettingsPanelEvents();
        return;
    }

    try {
        const panel = buildSettingsPanel();
        root.appendChild(panel);
        syncSettingsPanel();
        bindSettingsPanelEvents();
    } catch (error) {
        console.error('安卓宿主：加载设置面板失败', error);
    }
}

// ── Lite 外壳 UI（Tavo 风格第一档：首页聊天列表 + 底部导航 + 更多页）──
// 外壳是独立 overlay，不移动/不重建酒馆原有 DOM；所有功能入口都打开酒馆原有
// 顶栏 drawer（模拟点击其 .drawer-toggle，走酒馆自己的 doNavbarIconClick 逻辑），
// 插件、脚本、扩展行为完全不变。宽屏（>800px）不启用。
const liteShellRootId = 'sillydroid-lite-shell';
const liteShellDrawerTargets = {
    preset: 'ai-config-button',
    api: 'sys-settings-button',
    formatting: 'advanced-formatting-button',
    world: 'WI-SP-button',
    userSettings: 'user-settings-button',
    backgrounds: 'backgrounds-button',
    extensions: 'extensions-settings-button',
    plignins: 'server-plignins-button',
    persona: 'persona-management-button',
    characters: 'rightNavHolder',
};
let liteShellPage = 'home';
let liteShellSearchText = '';
let liteShellCharacterSearchText = '';
let liteShellSelectedCharacterIndex = null;
let liteShellEventsBound = false;

function isLiteShellNarrowScreen() {
    return window.matchMedia('(max-width: 800px)').matches;
}

function isLiteShellEnabled() {
    return getExtensionSettings().liteShellEnabled !== false && isLiteShellNarrowScreen();
}

function getTavernContext() {
    try {
        return globalThis.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

function liteShellEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
}

function openTavernDrawer(drawerId) {
    const drawer = document.getElementById(drawerId);
    const toggle = drawer?.querySelector(':scope > .drawer-toggle');
    const content = drawer?.querySelector(':scope > .drawer-content');
    if (!(toggle instanceof HTMLElement) || !(content instanceof HTMLElement)) {
        return false;
    }
    const shellRoot = document.getElementById(liteShellRootId);
    liteShellDrawerReturn = shellRoot instanceof HTMLElement && !shellRoot.classList.contains('is-hidden')
        ? liteShellPage
        : 'chat';
    hideLiteShell();
    // drawer-toggle 是开关语义：已打开时再点会关掉，所以只在未打开时模拟点击。
    if (!content.classList.contains('openDrawer')) {
        toggle.click();
    }
    syncLiteShellChrome();
    return true;
}

function openHostSettingsPanel() {
    if (!openTavernDrawer(liteShellDrawerTargets.extensions)) {
        return;
    }
    window.setTimeout(() => {
        const panel = document.getElementById(settingsPanelId);
        if (!(panel instanceof HTMLElement)) return;
        const content = panel.querySelector(':scope > .inline-drawer-content');
        const header = panel.querySelector(':scope > .inline-drawer-toggle');
        if (content instanceof HTMLElement && header instanceof HTMLElement
            && getComputedStyle(content).display === 'none') {
            header.click();
        }
        panel.scrollIntoView({ block: 'start' });
    }, 350);
}

function formatLiteShellTime(timestamp) {
    const value = Number(timestamp);
    if (!Number.isFinite(value) || value <= 0) return '';
    const date = new Date(value);
    const now = new Date();
    const sameDay = date.toDateString() === now.toDateString();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (sameDay) {
        return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    }
    if (date.toDateString() === yesterday.toDateString()) return '昨天';
    return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function liteShellLastMessageText(context) {
    if (!Array.isArray(context?.chat)) return '';
    for (let i = context.chat.length - 1; i >= 0; i--) {
        const mes = context.chat[i];
        if (mes && !mes.is_system && typeof mes.mes === 'string' && mes.mes.trim()) {
            return mes.mes.replace(/\{\{[^}]*\}\}/g, '').replace(/[*#>`]/g, '').trim();
        }
    }
    return '';
}

function liteShellSummaryText(character, context, index) {
    if (context && !context.groupId && String(context.characterId) === String(index)) {
        const lastMessage = liteShellLastMessageText(context);
        if (lastMessage) return lastMessage;
    }
    const fallback = character?.description || character?.first_mes || '';
    return String(fallback).replace(/\{\{[^}]*\}\}/g, '').replace(/[*#>`]/g, '').trim();
}

// 群成员在上游以角色头像文件名存放在 group.members 里（group-chats.js getGroupMembers 同款查法）。
function liteShellGroupMembers(group, characters) {
    if (!Array.isArray(group?.members)) return [];
    return group.members
        .map(member => characters.find(character => character?.avatar === member))
        .filter(Boolean);
}

function liteShellGroupSummaryText(group, context, characters) {
    if (context && String(context.groupId) === String(group.id)) {
        const lastMessage = liteShellLastMessageText(context);
        if (lastMessage) return lastMessage;
    }
    const memberNames = liteShellGroupMembers(group, characters)
        .map(character => character.name)
        .filter(name => typeof name === 'string' && name);
    if (memberNames.length > 0) {
        return `${memberNames.length} 人 · ${memberNames.join('、')}`;
    }
    return '点开开始群聊';
}

function liteShellAvatarImage(context, avatarFile) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.src = context?.getThumbnailUrl
        ? context.getThumbnailUrl('avatar', avatarFile)
        : `/thumbnail?type=avatar&file=${encodeURIComponent(avatarFile)}`;
    img.addEventListener('error', () => img.remove());
    return img;
}

function liteShellGroupAvatar(group, context, characters) {
    const avatarWrap = liteShellEl('span', 'sillydroid-lite-shell-avatar sillydroid-lite-shell-avatar-group');
    // 与上游 getGroupAvatar 一致：avatar_url 只有 data: 或 user 路径才算自定义群头像，
    // 否则（如默认 img/ai4.png）用成员头像拼贴。
    const avatarUrl = typeof group.avatar_url === 'string' ? group.avatar_url : '';
    if (avatarUrl.startsWith('data:') || avatarUrl.startsWith('user') || avatarUrl.startsWith('/user')) {
        avatarWrap.appendChild(liteShellEl('i', 'fa-solid fa-users sillydroid-lite-shell-avatar-letter'));
        const img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        img.src = avatarUrl;
        img.addEventListener('error', () => img.remove());
        avatarWrap.appendChild(img);
        return avatarWrap;
    }
    const memberAvatars = liteShellGroupMembers(group, characters)
        .map(character => character.avatar)
        .filter(avatar => avatar && avatar !== 'none')
        .slice(0, 4);
    if (memberAvatars.length === 0) {
        avatarWrap.appendChild(liteShellEl('i', 'fa-solid fa-users sillydroid-lite-shell-avatar-letter'));
        return avatarWrap;
    }
    const collage = liteShellEl('span',
        `sillydroid-lite-shell-avatar-collage${memberAvatars.length === 1 ? ' is-single' : ''}`);
    for (const avatarFile of memberAvatars) {
        collage.appendChild(liteShellAvatarImage(context, avatarFile));
    }
    avatarWrap.appendChild(collage);
    return avatarWrap;
}

async function openLiteShellGroup(group) {
    const wasSelected = String(getTavernContext()?.groupId) === String(group.id);
    hideLiteShell();
    // openGroupById 已选中该群时返回 false（无需切换）；生成中/保存中也会返回 false 且不切换。
    const opened = await openGroupById(group.id);
    if (opened || wasSelected) {
        // 与上游欢迎页/角色列表点击一致：记为下次启动自动打开的群，并保存设置。
        setActiveGroup(group.id);
        saveSettingsDebounced();
    }
    updateLiteShellChatBar();
    syncLiteShellChrome();
}

function renderLiteShellHomeList() {
    const list = document.getElementById('sillydroid-lite-shell-chat-list');
    if (!(list instanceof HTMLElement)) return;
    const context = getTavernContext();
    const characters = Array.isArray(context?.characters) ? context.characters : [];
    const groups = Array.isArray(context?.groups) ? context.groups : [];
    const keyword = liteShellSearchText.trim().toLowerCase();
    // 角色与群聊按最近聊天时间混排；两者 date_last_chat 都是毫秒时间戳（上游服务端/前端同口径）。
    const entries = [
        ...characters
            .map((character, index) => ({ kind: 'character', character, index, name: character?.name }))
            .filter(entry => typeof entry.name === 'string'),
        ...groups
            .map(group => ({ kind: 'group', group, name: group?.name }))
            .filter(entry => typeof entry.name === 'string' && entry.group.id !== undefined && entry.group.id !== null),
    ]
        .filter(entry => {
            if (!keyword) return true;
            if (entry.name.toLowerCase().includes(keyword)) return true;
            // 群聊还能按成员名搜，新手只记得群里有谁时也能找到。
            return entry.kind === 'group' && liteShellGroupMembers(entry.group, characters)
                .some(character => typeof character.name === 'string'
                    && character.name.toLowerCase().includes(keyword));
        })
        .sort((a, b) => {
            const aTime = Number(a.kind === 'group' ? a.group.date_last_chat : a.character.date_last_chat) || 0;
            const bTime = Number(b.kind === 'group' ? b.group.date_last_chat : b.character.date_last_chat) || 0;
            return bTime - aTime;
        });

    list.replaceChildren();
    if (entries.length === 0) {
        const trulyEmpty = characters.length === 0 && groups.length === 0;
        const empty = liteShellEl('div', 'sillydroid-lite-shell-empty');
        empty.appendChild(liteShellEl('div', 'sillydroid-lite-shell-empty-title',
            trulyEmpty ? '还没有角色' : '没有找到角色或群聊'));
        empty.appendChild(liteShellEl('div', 'sillydroid-lite-shell-empty-text',
            trulyEmpty ? '导入或创建你的第一个角色，就可以开始聊天了。' : '换个名字试试。'));
        if (trulyEmpty) {
            // 新手第一步直达角色面板（导入/创建都在那里），不用先猜底部导航。
            const action = liteShellEl('button', 'sillydroid-lite-shell-empty-action', '导入或创建角色');
            action.type = 'button';
            action.addEventListener('click', () => openTavernDrawer(liteShellDrawerTargets.characters));
            empty.appendChild(action);
        }
        list.appendChild(empty);
        return;
    }

    for (const entry of entries) {
        const isGroup = entry.kind === 'group';
        const item = liteShellEl('button', 'sillydroid-lite-shell-chat-item');
        item.type = 'button';
        if (isGroup) {
            item.appendChild(liteShellGroupAvatar(entry.group, context, characters));
        } else {
            const avatarWrap = liteShellEl('span', 'sillydroid-lite-shell-avatar');
            avatarWrap.appendChild(liteShellEl('span', 'sillydroid-lite-shell-avatar-letter',
                entry.name.trim().charAt(0) || '?'));
            if (entry.character.avatar) {
                avatarWrap.appendChild(liteShellAvatarImage(context, entry.character.avatar));
            }
            item.appendChild(avatarWrap);
        }

        const main = liteShellEl('span', 'sillydroid-lite-shell-chat-main');
        const topRow = liteShellEl('span', 'sillydroid-lite-shell-chat-top');
        topRow.appendChild(liteShellEl('span', 'sillydroid-lite-shell-chat-name', entry.name));
        if (isGroup) {
            topRow.appendChild(liteShellEl('span', 'sillydroid-lite-shell-chat-badge', '群聊'));
        }
        topRow.appendChild(liteShellEl('span', 'sillydroid-lite-shell-chat-time',
            formatLiteShellTime(isGroup ? entry.group.date_last_chat : entry.character.date_last_chat)));
        main.appendChild(topRow);
        main.appendChild(liteShellEl('span', 'sillydroid-lite-shell-chat-summary',
            isGroup
                ? liteShellGroupSummaryText(entry.group, context, characters)
                : (liteShellSummaryText(entry.character, context, entry.index) || '点开开始聊天')));
        item.appendChild(main);

        item.addEventListener('click', () => {
            if (isGroup) {
                void openLiteShellGroup(entry.group);
                return;
            }
            hideLiteShell();
            const ctx = getTavernContext();
            if (ctx?.selectCharacterById) {
                void ctx.selectCharacterById(entry.index);
            }
        });
        list.appendChild(item);
    }
}

// ── Lite UI v2：自己的角色页 / 连接页 ──
// 酒馆只做引擎：角色数据、API 配置都读写酒馆原有控件与上下文，
// 插件注入的设置块、菜单与按钮仍是原 DOM，只是被新界面承载，不丢功能。
function liteShellSetControlValue(id, value) {
    const control = document.getElementById(id);
    if (!(control instanceof HTMLElement) || !('value' in control)) return false;
    control.value = value;
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
}

function liteShellControlValue(id) {
    const control = document.getElementById(id);
    return control instanceof HTMLElement && 'value' in control ? String(control.value || '') : '';
}

function buildLiteShellCharactersPage() {
    const page = liteShellEl('section', 'sillydroid-lite-shell-page sillydroid-lite-shell-page-characters');
    page.dataset.page = 'characters';
    page.appendChild(liteShellEl('h1', 'sillydroid-lite-shell-title', '角色'));
    page.appendChild(liteShellEl('p', 'sillydroid-lite-shell-subtitle', '点角色看详情，开始聊天或编辑角色卡。'));

    const searchWrap = liteShellEl('div', 'sillydroid-lite-shell-search');
    searchWrap.appendChild(liteShellEl('i', 'fa-solid fa-magnifying-glass'));
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.placeholder = '搜索角色或群聊';
    searchInput.addEventListener('input', () => {
        liteShellCharacterSearchText = searchInput.value;
        renderLiteShellCharacters();
    });
    searchWrap.appendChild(searchInput);
    page.appendChild(searchWrap);

    const actions = liteShellEl('div', 'sillydroid-lite-shell-action-row');
    const importButton = liteShellEl('button', 'sillydroid-lite-shell-primary-btn', '导入 / 创建角色');
    importButton.type = 'button';
    importButton.addEventListener('click', () => openTavernDrawer(liteShellDrawerTargets.characters));
    actions.appendChild(importButton);
    const worldButton = liteShellEl('button', 'sillydroid-lite-shell-secondary-btn', '世界书');
    worldButton.type = 'button';
    worldButton.addEventListener('click', () => openTavernDrawer(liteShellDrawerTargets.world));
    actions.appendChild(worldButton);
    page.appendChild(actions);

    const detail = liteShellEl('div', 'sillydroid-lite-shell-character-detail is-hidden');
    detail.id = 'sillydroid-lite-shell-character-detail';
    page.appendChild(detail);

    const grid = liteShellEl('div', 'sillydroid-lite-shell-character-grid');
    grid.id = 'sillydroid-lite-shell-character-grid';
    page.appendChild(grid);
    return page;
}

function hideLiteShellCharacterDetail() {
    liteShellSelectedCharacterIndex = null;
    const detail = document.getElementById('sillydroid-lite-shell-character-detail');
    const grid = document.getElementById('sillydroid-lite-shell-character-grid');
    if (detail instanceof HTMLElement) detail.classList.add('is-hidden');
    if (grid instanceof HTMLElement) grid.classList.remove('is-hidden');
}

function showLiteShellCharacterDetail(index) {
    const context = getTavernContext();
    const character = Array.isArray(context?.characters) ? context.characters[index] : null;
    const detail = document.getElementById('sillydroid-lite-shell-character-detail');
    const grid = document.getElementById('sillydroid-lite-shell-character-grid');
    if (!character || !(detail instanceof HTMLElement)) return;
    liteShellSelectedCharacterIndex = index;
    detail.replaceChildren();

    const back = liteShellEl('button', 'sillydroid-lite-shell-text-btn', '‹ 返回角色列表');
    back.type = 'button';
    back.addEventListener('click', hideLiteShellCharacterDetail);
    detail.appendChild(back);

    const hero = liteShellEl('div', 'sillydroid-lite-shell-character-hero');
    const avatarWrap = liteShellEl('span', 'sillydroid-lite-shell-character-hero-avatar');
    avatarWrap.appendChild(liteShellEl('span', 'sillydroid-lite-shell-avatar-letter',
        String(character.name || '?').trim().charAt(0) || '?'));
    if (character.avatar && character.avatar !== 'none') {
        avatarWrap.appendChild(liteShellAvatarImage(context, character.avatar));
    }
    hero.appendChild(avatarWrap);
    const heroMain = liteShellEl('span', 'sillydroid-lite-shell-character-hero-main');
    heroMain.appendChild(liteShellEl('span', 'sillydroid-lite-shell-character-hero-name', character.name || '未命名角色'));
    const tags = Array.isArray(character.data?.tags) ? character.data.tags.filter(Boolean) : [];
    heroMain.appendChild(liteShellEl('span', 'sillydroid-lite-shell-character-hero-tags',
        tags.length > 0 ? tags.join(' · ') : '角色卡'));
    hero.appendChild(heroMain);
    detail.appendChild(hero);

    const clean = value => String(value || '').replace(/\{\{[^}]*\}\}/g, '').trim();
    const description = clean(character.description || character.data?.description || character.data?.creator_notes);
    const firstMes = clean(character.first_mes || character.data?.first_mes);
    if (description) {
        detail.appendChild(liteShellEl('h2', 'sillydroid-lite-shell-group-title', '角色介绍'));
        detail.appendChild(liteShellEl('p', 'sillydroid-lite-shell-character-text', description));
    }
    if (firstMes) {
        detail.appendChild(liteShellEl('h2', 'sillydroid-lite-shell-group-title', '开场白'));
        detail.appendChild(liteShellEl('p', 'sillydroid-lite-shell-character-text', firstMes));
    }

    const actions = liteShellEl('div', 'sillydroid-lite-shell-action-row');
    const start = liteShellEl('button', 'sillydroid-lite-shell-primary-btn', '开始聊天');
    start.type = 'button';
    start.addEventListener('click', () => {
        hideLiteShell();
        const ctx = getTavernContext();
        if (ctx?.selectCharacterById) void ctx.selectCharacterById(index);
    });
    actions.appendChild(start);
    const edit = liteShellEl('button', 'sillydroid-lite-shell-secondary-btn', '编辑角色卡');
    edit.type = 'button';
    edit.addEventListener('click', () => {
        if (!openTavernDrawer(liteShellDrawerTargets.characters)) return;
        window.setTimeout(() => {
            const card = document.getElementById(`CharID${index}`);
            if (card instanceof HTMLElement) card.click();
        }, 350);
    });
    actions.appendChild(edit);
    detail.appendChild(actions);

    detail.classList.remove('is-hidden');
    if (grid instanceof HTMLElement) grid.classList.add('is-hidden');
    detail.scrollIntoView({ block: 'start' });
}

function renderLiteShellCharacters() {
    const grid = document.getElementById('sillydroid-lite-shell-character-grid');
    if (!(grid instanceof HTMLElement)) return;
    if (liteShellSelectedCharacterIndex === null) {
        hideLiteShellCharacterDetail();
    }
    const context = getTavernContext();
    const characters = Array.isArray(context?.characters) ? context.characters : [];
    const groups = Array.isArray(context?.groups) ? context.groups : [];
    const keyword = liteShellCharacterSearchText.trim().toLowerCase();
    const entries = [
        ...characters.map((character, index) => ({ kind: 'character', character, index, name: character?.name })),
        ...groups.map(group => ({ kind: 'group', group, name: group?.name })),
    ].filter(entry => typeof entry.name === 'string'
        && (!keyword || entry.name.toLowerCase().includes(keyword)));

    grid.replaceChildren();
    if (entries.length === 0) {
        const empty = liteShellEl('div', 'sillydroid-lite-shell-empty');
        empty.appendChild(liteShellEl('div', 'sillydroid-lite-shell-empty-title', '还没有角色'));
        empty.appendChild(liteShellEl('div', 'sillydroid-lite-shell-empty-text', '点上方「导入 / 创建角色」添加第一个角色。'));
        grid.appendChild(empty);
        return;
    }
    for (const entry of entries) {
        const card = liteShellEl('button', 'sillydroid-lite-shell-character-card');
        card.type = 'button';
        if (entry.kind === 'group') {
            card.appendChild(liteShellGroupAvatar(entry.group, context, characters));
        } else {
            const avatarWrap = liteShellEl('span', 'sillydroid-lite-shell-character-card-avatar');
            avatarWrap.appendChild(liteShellEl('span', 'sillydroid-lite-shell-avatar-letter',
                entry.name.trim().charAt(0) || '?'));
            if (entry.character.avatar && entry.character.avatar !== 'none') {
                avatarWrap.appendChild(liteShellAvatarImage(context, entry.character.avatar));
            }
            card.appendChild(avatarWrap);
        }
        card.appendChild(liteShellEl('span', 'sillydroid-lite-shell-character-card-name', entry.name));
        card.appendChild(liteShellEl('span', 'sillydroid-lite-shell-character-card-hint',
            entry.kind === 'group' ? '群聊 · 点开进入' : '点开看详情'));
        card.addEventListener('click', () => {
            if (entry.kind === 'group') {
                void openLiteShellGroup(entry.group);
            } else {
                showLiteShellCharacterDetail(entry.index);
            }
        });
        grid.appendChild(card);
    }
}

function buildLiteShellApiPage() {
    const page = liteShellEl('section', 'sillydroid-lite-shell-page sillydroid-lite-shell-page-api');
    page.dataset.page = 'api';
    page.appendChild(liteShellEl('h1', 'sillydroid-lite-shell-title', '连接'));
    page.appendChild(liteShellEl('p', 'sillydroid-lite-shell-subtitle',
        '填接口地址和密钥就能聊。默认走聊天补全 · 自定义（兼容 OpenAI）。'));

    const statusCard = liteShellEl('div', 'sillydroid-lite-shell-card sillydroid-lite-shell-api-status-card');
    const statusText = liteShellEl('div', 'sillydroid-lite-shell-api-status', '尚未连接');
    statusText.id = 'sillydroid-lite-shell-api-status';
    statusCard.appendChild(statusText);
    const modeText = liteShellEl('div', 'sillydroid-lite-shell-row-hint', '');
    modeText.id = 'sillydroid-lite-shell-api-mode';
    statusCard.appendChild(modeText);
    page.appendChild(statusCard);

    const form = liteShellEl('div', 'sillydroid-lite-shell-card sillydroid-lite-shell-form-card');
    const field = (label, hint, input) => {
        const wrap = liteShellEl('label', 'sillydroid-lite-shell-field');
        wrap.appendChild(liteShellEl('span', 'sillydroid-lite-shell-field-label', label));
        wrap.appendChild(input);
        if (hint) wrap.appendChild(liteShellEl('small', 'sillydroid-lite-shell-row-hint', hint));
        return wrap;
    };
    const urlInput = document.createElement('input');
    urlInput.id = 'sillydroid-lite-shell-api-url';
    urlInput.className = 'sillydroid-lite-shell-input';
    urlInput.type = 'url';
    urlInput.autocomplete = 'off';
    urlInput.placeholder = '例如：https://api.example.com/v1';
    form.appendChild(field('接口地址', '中转或官方接口的 Base URL，一般以 /v1 结尾。', urlInput));

    const keyInput = document.createElement('input');
    keyInput.id = 'sillydroid-lite-shell-api-key';
    keyInput.className = 'sillydroid-lite-shell-input';
    keyInput.type = 'password';
    keyInput.autocomplete = 'off';
    keyInput.placeholder = '已保存的密钥留空不改；填写则替换';
    form.appendChild(field('密钥（API Key）', '只写入酒馆原有的密钥保存位置，不显示已保存的密钥。', keyInput));

    const modelInput = document.createElement('input');
    modelInput.id = 'sillydroid-lite-shell-api-model';
    modelInput.className = 'sillydroid-lite-shell-input';
    modelInput.autocomplete = 'off';
    modelInput.placeholder = '例如：gpt-4o-mini';
    modelInput.setAttribute('list', 'sillydroid-lite-shell-api-models');
    const modelList = document.createElement('datalist');
    modelList.id = 'sillydroid-lite-shell-api-models';
    form.appendChild(field('模型', '连接成功后可从下拉列表选，也可以直接手填模型名。', modelInput));
    form.appendChild(modelList);
    page.appendChild(form);

    const connect = liteShellEl('button', 'sillydroid-lite-shell-primary-btn sillydroid-lite-shell-connect-btn', '保存并连接');
    connect.type = 'button';
    connect.addEventListener('click', connectLiteShellApi);
    page.appendChild(connect);

    page.appendChild(liteShellEl('h2', 'sillydroid-lite-shell-group-title', '更多连接方式'));
    const moreCard = liteShellEl('div', 'sillydroid-lite-shell-card');
    const rows = [
        ['fa-list', '全部来源与高级设置', 'OpenAI、Claude、DeepSeek、文本补全等全部选项', () => openTavernDrawer(liteShellDrawerTargets.api)],
        ['fa-sliders', '模型设置（预设）', '温度、上下文长度、提示词', () => openTavernDrawer(liteShellDrawerTargets.preset)],
        ['fa-key', '密钥管理', '查看和管理已保存的密钥', () => openTavernDrawer(liteShellDrawerTargets.api)],
    ];
    for (const [icon, label, desc, action] of rows) {
        const row = liteShellEl('button', 'sillydroid-lite-shell-row');
        row.type = 'button';
        row.appendChild(liteShellEl('i', `fa-solid ${icon} sillydroid-lite-shell-row-icon`));
        const labelWrap = liteShellEl('span', 'sillydroid-lite-shell-row-label');
        labelWrap.appendChild(liteShellEl('span', '', label));
        labelWrap.appendChild(liteShellEl('small', 'sillydroid-lite-shell-row-hint', desc));
        row.appendChild(labelWrap);
        row.appendChild(liteShellEl('i', 'fa-solid fa-chevron-right sillydroid-lite-shell-row-arrow'));
        row.addEventListener('click', action);
        moreCard.appendChild(row);
    }
    page.appendChild(moreCard);
    return page;
}

function refreshLiteShellApiPage() {
    const statusEl = document.getElementById('sillydroid-lite-shell-api-status');
    const modeEl = document.getElementById('sillydroid-lite-shell-api-mode');
    const urlInput = document.getElementById('sillydroid-lite-shell-api-url');
    const modelInput = document.getElementById('sillydroid-lite-shell-api-model');
    const modelList = document.getElementById('sillydroid-lite-shell-api-models');
    if (!(statusEl instanceof HTMLElement)) return;
    const mainApi = liteShellControlValue('main_api');
    const source = liteShellControlValue('chat_completion_source');
    const modeNames = {
        openai: `聊天补全 · ${source === 'custom' ? '自定义（兼容 OpenAI）' : source || '未选来源'}`,
        textgenerationwebui: '文本补全',
        koboldhorde: 'AI Horde',
        kobold: 'KoboldAI Classic',
        novel: 'NovelAI',
    };
    if (modeEl instanceof HTMLElement) {
        modeEl.textContent = `当前模式：${modeNames[mainApi] || mainApi || '未设置'}`;
    }
    const onlineText = document.querySelector('#rm_api_block .online_status_text')?.textContent?.trim();
    statusEl.textContent = onlineText || '尚未连接';
    if (urlInput instanceof HTMLInputElement && document.activeElement !== urlInput) {
        urlInput.value = liteShellControlValue('custom_api_url_text');
    }
    if (modelInput instanceof HTMLInputElement && document.activeElement !== modelInput) {
        modelInput.value = liteShellControlValue('custom_model_id') || liteShellControlValue('model_custom_select');
    }
    if (modelList instanceof HTMLElement) {
        const select = document.getElementById('model_custom_select');
        modelList.replaceChildren();
        if (select instanceof HTMLSelectElement) {
            for (const option of select.options) {
                if (!option.value) continue;
                const item = document.createElement('option');
                item.value = option.value;
                modelList.appendChild(item);
            }
        }
    }
}

function connectLiteShellApi() {
    const url = document.getElementById('sillydroid-lite-shell-api-url')?.value?.trim() || '';
    const key = document.getElementById('sillydroid-lite-shell-api-key')?.value?.trim() || '';
    const model = document.getElementById('sillydroid-lite-shell-api-model')?.value?.trim() || '';
    const statusEl = document.getElementById('sillydroid-lite-shell-api-status');
    if (statusEl instanceof HTMLElement) statusEl.textContent = '正在连接…';
    // 写回酒馆原有控件并触发其原有事件，连接逻辑、密钥保存、模型拉取全走酒馆本体。
    liteShellSetControlValue('main_api', 'openai');
    liteShellSetControlValue('chat_completion_source', 'custom');
    if (url) liteShellSetControlValue('custom_api_url_text', url);
    if (key) liteShellSetControlValue('api_key_custom', key);
    if (model) {
        liteShellSetControlValue('custom_model_id', model);
        const select = document.getElementById('model_custom_select');
        if (select instanceof HTMLSelectElement
            && [...select.options].some(option => option.value === model)) {
            liteShellSetControlValue('model_custom_select', model);
        }
    }
    const keyInput = document.getElementById('sillydroid-lite-shell-api-key');
    if (keyInput instanceof HTMLInputElement) keyInput.value = '';
    window.setTimeout(() => {
        const connectButton = document.getElementById('api_button_openai');
        if (connectButton instanceof HTMLElement) connectButton.click();
        window.setTimeout(refreshLiteShellApiPage, 1800);
        window.setTimeout(refreshLiteShellApiPage, 4500);
    }, 150);
}

function buildLiteShellMorePage() {
    // 功能总目录：新手按大白话名字找功能，搜索框按名称/说明/别名（含英文原名）过滤。
    const page = liteShellEl('section', 'sillydroid-lite-shell-page sillydroid-lite-shell-page-more');
    page.dataset.page = 'more';
    page.appendChild(liteShellEl('h1', 'sillydroid-lite-shell-title', '功能'));
    page.appendChild(liteShellEl('p', 'sillydroid-lite-shell-subtitle', '酒馆的全部功能都在这里，搜名字就能找到。插件功能一个不少。'));

    const searchWrap = liteShellEl('div', 'sillydroid-lite-shell-search');
    searchWrap.appendChild(liteShellEl('i', 'fa-solid fa-magnifying-glass'));
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.placeholder = '搜索功能，如：世界书、预设、api、主题';
    searchWrap.appendChild(searchInput);
    page.appendChild(searchWrap);

    const groups = [
        ['常用', [
            ['fa-plug', 'API 连接', '填密钥和接口地址，选模型来源', 'api key 密钥 接口 地址 自定义 openai custom 连接 模型来源 中转', () => showLiteShell('api')],
            ['fa-sliders', '模型设置（预设）', '温度、上下文长度、提示词', '预设 preset 温度 上下文 提示词 采样 top p 种子 流式', () => openTavernDrawer(liteShellDrawerTargets.preset)],
            ['fa-address-card', '角色卡', '导入、创建和管理角色', '角色 角色卡 character 导入 创建 人设', () => showLiteShell('characters')],
            ['fa-book-atlas', '世界书', '设定集与触发词', '世界书 lorebook world info 设定 触发词 条目', () => openTavernDrawer(liteShellDrawerTargets.world)],
        ]],
        ['扩展与插件', [
            ['fa-puzzle-piece', '扩展插件', '第三方功能：脚本、小白盒等', '扩展 插件 extensions 脚本 slash runner 小白盒 第三方', () => openTavernDrawer(liteShellDrawerTargets.extensions)],
            ['fa-server', '后端插件', '服务器端插件管理', '后端 插件 server plugins 服务器', () => openTavernDrawer(liteShellDrawerTargets.plignins)],
        ]],
        ['外观与身份', [
            ['fa-palette', '主题外观', '颜色、字体与界面样式', '主题 外观 颜色 字体 theme 用户设置 界面', () => openTavernDrawer(liteShellDrawerTargets.userSettings)],
            ['fa-panorama', '背景', '聊天背景图', '背景 background 背景图 壁纸', () => openTavernDrawer(liteShellDrawerTargets.backgrounds)],
            ['fa-face-smile', '用户身份', '你的名字和头像', '用户 身份 persona 名字 头像 人设', () => openTavernDrawer(liteShellDrawerTargets.persona)],
            ['fa-font', '格式化', '提示词格式与上下文模板', '格式化 formatting instruct 上下文 模板 格式', () => openTavernDrawer(liteShellDrawerTargets.formatting)],
        ]],
        ['系统与宿主', [
            ['fa-mobile-screen', '安卓宿主设置', '应用更新、通知、主题与外壳开关', '宿主 安卓 设置 更新 通知 版本 反馈 外壳', openHostSettingsPanel],
        ]],
    ];

    const groupBlocks = [];
    for (const [groupTitle, items] of groups) {
        const heading = liteShellEl('h2', 'sillydroid-lite-shell-group-title', groupTitle);
        page.appendChild(heading);
        const card = liteShellEl('div', 'sillydroid-lite-shell-card');
        const rows = [];
        for (const [icon, label, desc, keywords, action] of items) {
            const row = liteShellEl('button', 'sillydroid-lite-shell-row');
            row.type = 'button';
            row.dataset.searchText = `${label} ${desc} ${keywords}`.toLowerCase();
            row.appendChild(liteShellEl('i', `fa-solid ${icon} sillydroid-lite-shell-row-icon`));
            const labelWrap = liteShellEl('span', 'sillydroid-lite-shell-row-label');
            labelWrap.appendChild(liteShellEl('span', '', label));
            labelWrap.appendChild(liteShellEl('small', 'sillydroid-lite-shell-row-hint', desc));
            row.appendChild(labelWrap);
            row.appendChild(liteShellEl('i', 'fa-solid fa-chevron-right sillydroid-lite-shell-row-arrow'));
            row.addEventListener('click', action);
            card.appendChild(row);
            rows.push(row);
        }
        page.appendChild(card);
        groupBlocks.push({ heading, card, rows });
    }

    const emptyHint = liteShellEl('div', 'sillydroid-lite-shell-empty is-hidden');
    emptyHint.appendChild(liteShellEl('div', 'sillydroid-lite-shell-empty-title', '没找到这个功能'));
    emptyHint.appendChild(liteShellEl('div', 'sillydroid-lite-shell-empty-text', '换个说法试试，如：密钥、预设、设定、插件、主题。'));
    page.appendChild(emptyHint);

    searchInput.addEventListener('input', () => {
        const keyword = searchInput.value.trim().toLowerCase();
        let anyVisible = false;
        for (const { heading, card, rows } of groupBlocks) {
            let groupVisible = false;
            for (const row of rows) {
                const hit = !keyword || row.dataset.searchText.includes(keyword);
                row.classList.toggle('is-hidden', !hit);
                if (hit) groupVisible = true;
            }
            heading.classList.toggle('is-hidden', !groupVisible);
            card.classList.toggle('is-hidden', !groupVisible);
            if (groupVisible) anyVisible = true;
        }
        emptyHint.classList.toggle('is-hidden', anyVisible);
    });

    page.appendChild(liteShellEl('h2', 'sillydroid-lite-shell-group-title', '界面'));
    const card = liteShellEl('div', 'sillydroid-lite-shell-card');
    const classicRow = liteShellEl('label', 'sillydroid-lite-shell-row');
    classicRow.appendChild(liteShellEl('i', 'fa-solid fa-table-columns sillydroid-lite-shell-row-icon'));
    const classicLabel = liteShellEl('span', 'sillydroid-lite-shell-row-label');
    classicLabel.appendChild(liteShellEl('span', '', '经典界面'));
    classicLabel.appendChild(liteShellEl('small', 'sillydroid-lite-shell-row-hint',
        '关闭外壳，回到酒馆原始顶栏界面'));
    classicRow.appendChild(classicLabel);
    const classicToggle = document.createElement('input');
    classicToggle.type = 'checkbox';
    classicToggle.className = 'sillydroid-lite-shell-switch';
    classicToggle.checked = getExtensionSettings().liteShellEnabled === false;
    classicToggle.addEventListener('change', () => setLiteShellEnabled(!classicToggle.checked));
    classicRow.appendChild(classicToggle);
    card.appendChild(classicRow);
    page.appendChild(card);
    return page;
}

function buildLiteShell() {
    if (document.getElementById(liteShellRootId)) return;

    const root = liteShellEl('div', 'sillydroid-lite-shell is-hidden');
    root.id = liteShellRootId;

    const homePage = liteShellEl('section', 'sillydroid-lite-shell-page sillydroid-lite-shell-page-home');
    homePage.dataset.page = 'home';
    homePage.appendChild(liteShellEl('h1', 'sillydroid-lite-shell-title', '聊天'));
    homePage.appendChild(liteShellEl('p', 'sillydroid-lite-shell-subtitle', '心栈 Lite · 点一个角色继续聊'));
    const searchWrap = liteShellEl('div', 'sillydroid-lite-shell-search');
    searchWrap.appendChild(liteShellEl('i', 'fa-solid fa-magnifying-glass'));
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.placeholder = '搜索角色或群聊';
    searchInput.addEventListener('input', () => {
        liteShellSearchText = searchInput.value;
        renderLiteShellHomeList();
    });
    searchWrap.appendChild(searchInput);
    homePage.appendChild(searchWrap);
    const list = liteShellEl('div', 'sillydroid-lite-shell-chat-list');
    list.id = 'sillydroid-lite-shell-chat-list';
    homePage.appendChild(list);
    root.appendChild(homePage);
    root.appendChild(buildLiteShellCharactersPage());
    root.appendChild(buildLiteShellApiPage());
    root.appendChild(buildLiteShellMorePage());

    const nav = liteShellEl('nav', 'sillydroid-lite-shell-nav');
    const navItems = [
        ['home', 'fa-comments', '聊天', () => showLiteShell('home')],
        ['characters', 'fa-address-card', '角色', () => showLiteShell('characters')],
        ['api', 'fa-plug', '连接', () => showLiteShell('api')],
        ['more', 'fa-layer-group', '功能', () => showLiteShell('more')],
    ];
    for (const [key, icon, label, action] of navItems) {
        const button = liteShellEl('button', 'sillydroid-lite-shell-nav-item');
        button.type = 'button';
        button.dataset.nav = key;
        button.appendChild(liteShellEl('i', `fa-solid ${icon}`));
        button.appendChild(liteShellEl('span', '', label));
        button.addEventListener('click', action);
        nav.appendChild(button);
    }
    root.appendChild(nav);

    // 箭头折叠按钮固定一个位置（导航栏对齐左下角，箭头在导航栏右下边缘）：
    // 展开时向左、折叠时向右，位置不变，点它切换。
    const navToggle = liteShellEl('button', 'sillydroid-lite-shell-nav-toggle');
    navToggle.type = 'button';
    navToggle.appendChild(liteShellEl('i', 'fa-solid fa-chevron-left'));
    navToggle.addEventListener('click', () => {
        setLiteShellNavCollapsed(getExtensionSettings().liteShellNavCollapsed !== true);
    });
    root.appendChild(navToggle);
    const navCollapsed = getExtensionSettings().liteShellNavCollapsed === true;
    root.classList.toggle('is-nav-collapsed', navCollapsed);
    syncLiteShellNavToggle(navCollapsed);
    document.body.appendChild(root);

    const backButton = liteShellEl('button', 'sillydroid-lite-shell-float sillydroid-lite-shell-float-back is-hidden');
    backButton.type = 'button';
    backButton.id = 'sillydroid-lite-shell-back';
    backButton.title = '返回首页';
    backButton.appendChild(liteShellEl('i', 'fa-solid fa-house'));
    backButton.addEventListener('click', () => showLiteShell('home'));
    document.body.appendChild(backButton);

    const classicEntry = liteShellEl('button', 'sillydroid-lite-shell-float sillydroid-lite-shell-float-classic is-hidden', 'Lite 外壳');
    classicEntry.type = 'button';
    classicEntry.id = 'sillydroid-lite-shell-classic-entry';
    classicEntry.title = '开启 Lite 外壳界面';
    classicEntry.addEventListener('click', () => setLiteShellEnabled(true));
    document.body.appendChild(classicEntry);
    buildLiteShellChatBar();
    buildLiteShellDrawerBar();
}

function syncLiteShellFloats() {
    const root = document.getElementById(liteShellRootId);
    const shellVisible = root instanceof HTMLElement && !root.classList.contains('is-hidden');
    const backButton = document.getElementById('sillydroid-lite-shell-back');
    const classicEntry = document.getElementById('sillydroid-lite-shell-classic-entry');
    if (backButton instanceof HTMLElement) {
        backButton.classList.toggle('is-hidden', !(isLiteShellEnabled() && !shellVisible));
    }
    if (classicEntry instanceof HTMLElement) {
        classicEntry.classList.toggle('is-hidden',
            !(getExtensionSettings().liteShellEnabled === false && isLiteShellNarrowScreen()));
    }
    syncLiteShellChrome();
}

function isLiteShellVisible() {
    const root = document.getElementById(liteShellRootId);
    return root instanceof HTMLElement && !root.classList.contains('is-hidden');
}

function showLiteShell(page = 'home') {
    if (!isLiteShellEnabled()) return;
    buildLiteShell();
    closeOpenTavernDrawers();
    liteShellPage = page;
    const root = document.getElementById(liteShellRootId);
    if (!(root instanceof HTMLElement)) return;
    root.classList.remove('is-hidden');
    root.querySelectorAll('.sillydroid-lite-shell-page').forEach(el => {
        el.classList.toggle('is-active', el.dataset.page === page);
    });
    root.querySelectorAll('.sillydroid-lite-shell-nav-item').forEach(el => {
        el.classList.toggle('is-active', el.dataset.nav === page);
    });
    if (page === 'home') {
        renderLiteShellHomeList();
    } else if (page === 'characters') {
        renderLiteShellCharacters();
    } else if (page === 'api') {
        refreshLiteShellApiPage();
    }
    syncLiteShellFloats();
}

function hideLiteShell() {
    const root = document.getElementById(liteShellRootId);
    if (root instanceof HTMLElement) {
        root.classList.add('is-hidden');
    }
    syncLiteShellFloats();
}

// 箭头按钮位置固定，只翻方向：展开时向左（点它折叠），折叠时向右（点它弹出）。
function syncLiteShellNavToggle(collapsed) {
    const toggle = document.querySelector('.sillydroid-lite-shell-nav-toggle');
    if (!(toggle instanceof HTMLElement)) return;
    const label = collapsed ? '展开导航栏' : '折叠导航栏';
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    const icon = toggle.querySelector('i');
    if (icon instanceof HTMLElement) {
        icon.className = `fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-left'}`;
    }
}

// 侧边导航栏折叠状态：导航栏对齐左下角，折叠后内容占满宽度；状态记住。
function setLiteShellNavCollapsed(collapsed) {
    const normalized = collapsed === true;
    saveExtensionSetting('liteShellNavCollapsed', normalized);
    const root = document.getElementById(liteShellRootId);
    if (root instanceof HTMLElement) {
        root.classList.toggle('is-nav-collapsed', normalized);
    }
    syncLiteShellNavToggle(normalized);
}

function syncLiteShellVisibility(enabled) {
    buildLiteShell();
    if (enabled && isLiteShellNarrowScreen()) {
        showLiteShell('home');
    } else {
        hideLiteShell();
    }
    syncLiteShellFloats();
}

function initLiteShell() {
    // 首次构建才默认显示首页；init 可能被 activate 与 jQuery 入口重复调用，
    // 若用户已经进入聊天/抽屉（外壳已隐藏），重复 init 不得把外壳重新盖回去。
    const shellAlreadyBuilt = document.getElementById(liteShellRootId) instanceof HTMLElement;
    const shellWasVisible = isLiteShellVisible();
    buildLiteShell();
    observeLiteShellDrawers();
    updateLiteShellChatBar();
    syncLiteShellChrome();
    if (isLiteShellEnabled() && (!shellAlreadyBuilt || shellWasVisible)) {
        showLiteShell(shellAlreadyBuilt ? liteShellPage : 'home');
    } else {
        syncLiteShellFloats();
    }
    if (liteShellEventsBound) return;
    liteShellEventsBound = true;
    // 角色/群聊数据在 APP_READY 后才齐全；打开首页时也会现取，这里保证首屏列表正确。
    // 但若用户在 APP_READY 前已点进聊天或打开抽屉（外壳已隐藏），只刷新数据，
    // 不重新显示外壳盖住聊天页，也不关掉用户正在看的抽屉。
    eventSource.on(event_types.APP_READY, () => {
        observeLiteShellDrawers();
        updateLiteShellChatBar();
        if (isLiteShellEnabled() && isLiteShellVisible()) {
            showLiteShell(liteShellPage);
        } else {
            if (liteShellPage === 'home') {
                renderLiteShellHomeList();
            }
            syncLiteShellFloats();
        }
        syncLiteShellChrome();
    });
    eventSource.on(event_types.CHAT_CHANGED, () => {
        updateLiteShellChatBar();
        const root = document.getElementById(liteShellRootId);
        if (root instanceof HTMLElement && !root.classList.contains('is-hidden')
            && liteShellPage === 'home') {
            renderLiteShellHomeList();
        }
    });
    window.addEventListener('resize', () => {
        if (!isLiteShellNarrowScreen()) {
            hideLiteShell();
        }
        syncLiteShellFloats();
        syncLiteShellChrome();
    });
}


// ── Lite 外壳全面改造：聊天顶栏 + 抽屉返回栏 ──
// 外壳开启且窄屏时给 <html> 加 sillydroid-lite-shell-active，全部新样式挂在此 class 下；
// 经典界面/宽屏移除 class，酒馆恢复原样。酒馆原顶栏功能在外壳「更多」页逐项有等价入口。
const liteShellActiveClass = 'sillydroid-lite-shell-active';
const liteShellDrawerTitles = {
    'ai-config-button': '模型设置（预设）',
    'sys-settings-button': 'API 连接',
    'advanced-formatting-button': '格式化',
    'WI-SP-button': '世界书',
    'user-settings-button': '主题外观',
    'backgrounds-button': '背景',
    'extensions-settings-button': '扩展插件',
    'server-plignins-button': '后端插件',
    'persona-management-button': '用户身份',
    'rightNavHolder': '角色卡',
};
let liteShellDrawerReturn = 'chat';
let liteShellDrawerObserver = null;

function syncLiteShellActiveClass() {
    document.documentElement.classList.toggle(liteShellActiveClass, isLiteShellEnabled());
}

function buildLiteShellChatBar() {
    if (document.getElementById('sillydroid-lite-shell-chatbar')) return;
    const bar = liteShellEl('div', 'sillydroid-lite-shell-chatbar is-hidden');
    bar.id = 'sillydroid-lite-shell-chatbar';
    const back = liteShellEl('button', 'sillydroid-lite-shell-chatbar-btn');
    back.type = 'button';
    back.title = '返回首页';
    back.appendChild(liteShellEl('i', 'fa-solid fa-chevron-left'));
    back.addEventListener('click', () => showLiteShell('home'));
    bar.appendChild(back);
    const avatar = liteShellEl('span', 'sillydroid-lite-shell-chatbar-avatar');
    avatar.id = 'sillydroid-lite-shell-chatbar-avatar';
    bar.appendChild(avatar);
    const name = liteShellEl('span', 'sillydroid-lite-shell-chatbar-name', '心栈 Lite');
    name.id = 'sillydroid-lite-shell-chatbar-name';
    bar.appendChild(name);
    const menu = liteShellEl('button', 'sillydroid-lite-shell-chatbar-btn');
    menu.type = 'button';
    menu.title = '更多';
    menu.appendChild(liteShellEl('i', 'fa-solid fa-ellipsis'));
    menu.addEventListener('click', () => showLiteShell('more'));
    bar.appendChild(menu);
    document.body.appendChild(bar);
}

function updateLiteShellChatBar() {
    const nameEl = document.getElementById('sillydroid-lite-shell-chatbar-name');
    const avatarEl = document.getElementById('sillydroid-lite-shell-chatbar-avatar');
    if (!(nameEl instanceof HTMLElement) || !(avatarEl instanceof HTMLElement)) return;
    const context = getTavernContext();
    const character = Array.isArray(context?.characters)
        ? context.characters[Number(context.characterId)]
        : null;
    const group = Array.isArray(context?.groups)
        ? context.groups.find(item => String(item?.id) === String(context.groupId))
        : null;
    const displayName = character?.name || group?.name || context?.name2 || '心栈 Lite';
    nameEl.textContent = displayName;
    avatarEl.replaceChildren(liteShellEl('span', 'sillydroid-lite-shell-avatar-letter',
        String(displayName).trim().charAt(0) || '?'));
    if (character?.avatar) {
        const img = document.createElement('img');
        img.alt = '';
        img.src = context?.getThumbnailUrl
            ? context.getThumbnailUrl('avatar', character.avatar)
            : `/thumbnail?type=avatar&file=${encodeURIComponent(character.avatar)}`;
        img.addEventListener('error', () => img.remove());
        avatarEl.appendChild(img);
    }
}

function buildLiteShellDrawerBar() {
    if (document.getElementById('sillydroid-lite-shell-drawerbar')) return;
    const bar = liteShellEl('div', 'sillydroid-lite-shell-drawerbar is-hidden');
    bar.id = 'sillydroid-lite-shell-drawerbar';
    const back = liteShellEl('button', 'sillydroid-lite-shell-chatbar-btn');
    back.type = 'button';
    back.title = '返回';
    back.appendChild(liteShellEl('i', 'fa-solid fa-chevron-left'));
    back.addEventListener('click', closeLiteShellDrawer);
    bar.appendChild(back);
    const title = liteShellEl('span', 'sillydroid-lite-shell-drawerbar-title', '');
    title.id = 'sillydroid-lite-shell-drawerbar-title';
    bar.appendChild(title);
    document.body.appendChild(bar);
}

function getOpenTavernDrawer() {
    const content = document.querySelector('#top-settings-holder .drawer-content.openDrawer');
    const drawer = content?.closest('.drawer');
    return drawer instanceof HTMLElement ? drawer : null;
}

function closeOpenTavernDrawers() {
    document.querySelectorAll('#top-settings-holder .drawer-content.openDrawer').forEach(content => {
        const toggle = content.closest('.drawer')?.querySelector(':scope > .drawer-toggle');
        if (toggle instanceof HTMLElement) toggle.click();
    });
}

function closeLiteShellDrawer() {
    closeOpenTavernDrawers();
    if (['home', 'characters', 'api', 'more'].includes(liteShellDrawerReturn)) {
        showLiteShell(liteShellDrawerReturn);
    } else {
        hideLiteShell();
    }
    syncLiteShellChrome();
}

function syncLiteShellChrome() {
    syncLiteShellActiveClass();
    const root = document.getElementById(liteShellRootId);
    const shellVisible = root instanceof HTMLElement && !root.classList.contains('is-hidden');
    const openDrawer = getOpenTavernDrawer();
    const chatBar = document.getElementById('sillydroid-lite-shell-chatbar');
    if (chatBar instanceof HTMLElement) {
        chatBar.classList.toggle('is-hidden', !(isLiteShellEnabled() && !shellVisible && !openDrawer));
    }
    const drawerBar = document.getElementById('sillydroid-lite-shell-drawerbar');
    if (drawerBar instanceof HTMLElement) {
        const showBar = isLiteShellEnabled() && openDrawer !== null;
        drawerBar.classList.toggle('is-hidden', !showBar);
        if (showBar) {
            const titleEl = document.getElementById('sillydroid-lite-shell-drawerbar-title');
            if (titleEl instanceof HTMLElement) {
                titleEl.textContent = liteShellDrawerTitles[openDrawer.id] || '设置';
            }
        }
    }
}

function observeLiteShellDrawers() {
    if (liteShellDrawerObserver) return;
    const contents = document.querySelectorAll('#top-settings-holder .drawer-content');
    if (contents.length === 0) return;
    liteShellDrawerObserver = new MutationObserver(() => syncLiteShellChrome());
    contents.forEach(content => {
        liteShellDrawerObserver.observe(content, { attributes: true, attributeFilter: ['class'] });
    });
}

// ── 对话补全预设页分类折叠（与主版同步）──
function presetBlockOf(controlId, blockSelector) {
    const control = document.getElementById(controlId);
    if (!(control instanceof HTMLElement)) return null;
    const block = blockSelector ? control.closest(blockSelector) : control.parentElement;
    return block instanceof HTMLElement ? block : null;
}

function createPresetFold({ key, title, nodes, defaultOpen }) {
    const fold = document.createElement('div');
    fold.className = `sillydroid-host-preset-fold sillydroid-host-preset-fold--${key}`;

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'sillydroid-host-preset-toggle';
    toggleBtn.setAttribute('aria-expanded', String(defaultOpen));

    const titleSpan = document.createElement('span');
    titleSpan.className = 'sillydroid-host-preset-title';
    titleSpan.textContent = title;

    const chevron = document.createElement('i');
    chevron.className = `fa-solid ${defaultOpen ? 'fa-chevron-up' : 'fa-chevron-down'} sillydroid-host-preset-chevron`;
    chevron.setAttribute('aria-hidden', 'true');

    toggleBtn.append(titleSpan, chevron);

    const body = document.createElement('div');
    body.className = 'sillydroid-host-preset-body';
    body.style.display = defaultOpen ? 'flex' : 'none';
    for (const node of nodes) {
        body.append(node);
    }
    fold.classList.toggle('is-open', defaultOpen);

    let open = defaultOpen;
    toggleBtn.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        open = !open;
        fold.classList.toggle('is-open', open);
        toggleBtn.setAttribute('aria-expanded', String(open));
        chevron.className = `fa-solid ${open ? 'fa-chevron-up' : 'fa-chevron-down'} sillydroid-host-preset-chevron`;
        body.style.display = open ? 'flex' : 'none';
    });

    fold.append(toggleBtn, body);
    return fold;
}

function organizeOpenAiPresetPanel() {
    if (!window.matchMedia('(max-width: 800px)').matches) return;

    const rangeBlock = document.getElementById('range_block_openai');
    if (!(rangeBlock instanceof HTMLElement)) return;
    if (rangeBlock.dataset.sillydroidPresetOrganized === 'true') return;
    if (rangeBlock.querySelector(':scope > .sillydroid-host-preset-groups')) return;

    const range = '.range-block';
    const drawer = '.inline-drawer';
    const collect = specs => specs
        .map(([controlId, selector]) => presetBlockOf(controlId, selector))
        .filter((node, index, all) => node && all.indexOf(node) === index);

    // 基础：解锁上下文上限、上下文长度、最大回复长度、备选回复数、流式传输，
    // 外加来源专属的 Middle-out 与费用提示（data-source 显隐随节点保留）。
    const basicNodes = collect([
        ['oai_max_context_unlocked', range],
        ['openai_max_context', range],
        ['openai_max_tokens', range],
        ['n_openai', range],
        ['openrouter_middleout', range],
        ['openrouter_max_prompt_cost', null],
        ['electronhub_max_prompt_cost', null],
        ['chutes_max_prompt_cost', null],
        ['stream_toggle', range],
    ]);
    const separator = rangeBlock.querySelector(':scope > hr');
    if (separator instanceof HTMLElement) {
        basicNodes.push(separator);
    }

    // 采样：温度、频率/存在惩罚、Top K、Top P、重复惩罚、Min P、Top A、种子。
    const samplingNodes = collect([
        ['temp_openai', range],
        ['freq_pen_openai', range],
        ['pres_pen_openai', range],
        ['top_k_openai', range],
        ['top_p_openai', range],
        ['repetition_penalty_openai', range],
        ['min_p_openai', range],
        ['top_a_openai', range],
        ['seed_openai', range],
    ]);

    // 提示词：快速提示词编辑、实用提示词（#range_block_openai 内），
    // 角色名称行为、续写后缀（#openai_settings 内的 inline-drawer，跨容器移入）。
    const promptNodes = collect([
        ['main_prompt_quick_edit_textarea', drawer],
        ['impersonation_prompt_textarea', drawer],
        ['names_behavior', drawer],
        ['continue_postfix', drawer],
    ]);

    // 高级：续写预填充、压缩系统消息、函数调用、内联媒体（含图片画质）、推理强度、Logit 偏置，
    // 以及同区的来源专属项（系统提示、联网搜索、交错思考、请求图片、显示推理、详细程度、Claude 预填充）。
    // 推理强度/详细程度的容器没有 .range-block，用其 data-source 容器定位。
    const advancedNodes = collect([
        ['continue_prefill', range],
        ['squash_system_messages', range],
        ['use_sysprompt', range],
        ['openai_enable_web_search', range],
        ['openai_function_calling', range],
        ['tool_reasoning_mode', range],
        ['openai_media_inlining', range],
        ['openai_request_images', range],
        ['openai_show_thoughts', range],
        ['openai_reasoning_effort', '[data-source]'],
        ['openai_verbosity', '[data-source]'],
        ['claude_assistant_prefill', range],
        ['logit_bias_openai', range],
    ]);

    if (basicNodes.length === 0 && samplingNodes.length === 0) {
        // 面板结构与预期不符时不硬搬，等下次 init/重试再看。
        return;
    }

    const groups = document.createElement('div');
    groups.className = 'sillydroid-host-preset-groups';
    groups.append(
        createPresetFold({ key: 'basic', title: '基础', nodes: basicNodes, defaultOpen: true }),
        createPresetFold({ key: 'sampling', title: '采样', nodes: samplingNodes, defaultOpen: false }),
        createPresetFold({ key: 'prompts', title: '提示词', nodes: promptNodes, defaultOpen: false }),
        createPresetFold({ key: 'advanced', title: '高级', nodes: advancedNodes, defaultOpen: false }),
    );
    rangeBlock.prepend(groups);
    rangeBlock.dataset.sillydroidPresetOrganized = 'true';
}

let presetPanelOrganizeAttempts = 0;
function scheduleOrganizeOpenAiPresetPanel() {
    organizeOpenAiPresetPanel();
    const rangeBlock = document.getElementById('range_block_openai');
    const done = rangeBlock instanceof HTMLElement
        && rangeBlock.dataset.sillydroidPresetOrganized === 'true';
    if (!done && presetPanelOrganizeAttempts < 10) {
        presetPanelOrganizeAttempts += 1;
        window.setTimeout(scheduleOrganizeOpenAiPresetPanel, 500);
    }
}


async function init() {
    getExtensionSettings();
    bindGenerationStatusEvents();
    bindHostVersionInfoRefresh();
    syncMessageAlertListener();
    applyThemeState();
    observeAndroidMultipleSelect2();
    observeWorldBookEntryEdit();
    scheduleOrganizeOpenAiPresetPanel();
    // Lite 界面已改为酒馆前端第一方实现（public/scripts/xinzhan-lite.js），
    // 宿主扩展不再盖外壳，避免两套界面叠加透底。旧外壳代码保留但不启动。
    await ensureSettingsPanel();
}

export async function activate() {
    await init();
}

jQuery(() => {
    void init();
});
