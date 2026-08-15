import { useEffect, useState, useCallback, useRef } from "react";
import {
  api,
  type CodexOAuthStatus,
  type HealthResponse,
  type NcmAuthStatus,
  type NcmQrCheckStatus,
  type NcmQrSession,
} from "../api/client";
import { useI18n } from "../i18n/context";

const MASKED_SETTING = "***已配置***";
const LLM_DEFAULTS: Record<string, { baseUrl: string; model: string }> = {
  anthropic: { baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-20250514" },
  codex: { baseUrl: "", model: "gpt-5.3-codex" },
  openai: { baseUrl: "https://api.openai.com", model: "gpt-5.3" },
  "openai-compatible": { baseUrl: "", model: "" },
};

const SERVICE_META: Record<string, { icon: string; label: string }> = {
  ncm:       { icon: "☁️",  label: "Netease Cloud Music" },
  llm:       { icon: "🤖",  label: "AI Model" },
  tts:       { icon: "🎙️",  label: "Fish Audio TTS" },
  weather:   { icon: "🌤️",  label: "OpenWeather" },
  calendar:  { icon: "📅",  label: "Feishu Calendar" },
};

type Field = {
  key: string;
  label: string;
  sensitive: boolean;
  service: string;
  placeholder?: string;
  defaultValue?: string;
  options?: Array<{ value: string; label: string }>;
  hiddenFor?: string[];
};

export default function SettingsPage() {
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [codexOAuth, setCodexOAuth] = useState<CodexOAuthStatus | null>(null);
  const [codexLoginPending, setCodexLoginPending] = useState(false);
  const [codexLoginMessage, setCodexLoginMessage] = useState("");
  const [ncmAuth, setNcmAuth] = useState<NcmAuthStatus | null>(null);
  const [ncmQrSession, setNcmQrSession] = useState<NcmQrSession | null>(null);
  const [ncmQrStatus, setNcmQrStatus] = useState<NcmQrCheckStatus["state"] | "idle" | "network-error">("idle");
  const [ncmLoginMessage, setNcmLoginMessage] = useState("");
  const [ncmQrStarting, setNcmQrStarting] = useState(false);
  const [ncmLogoutPending, setNcmLogoutPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(null);
  const pendingSettingsRef = useRef<Record<string, string>>({});
  const ncmPollTimerRef = useRef<number | null>(null);
  const ncmPollTimeoutRef = useRef<number | null>(null);
  const ncmQrKeyRef = useRef<string | null>(null);
  const ncmQrDeadlineRef = useRef<number | null>(null);
  const ncmQrGenerationRef = useRef(0);
  const ncmUnmountedRef = useRef(false);
  const { t } = useI18n();

  useEffect(() => {
    api.getSettings()
      .then((values) => setSettings(Object.fromEntries(
        Object.entries(values).filter(([key]) => !key.startsWith("ncm_") || key === "ncm_uid")
      )))
      .catch(console.error);
    api.getHealth().then(setHealth).catch(console.error);
    api.getCodexOAuthStatus().then(setCodexOAuth).catch(console.error);
    api.getNcmAuthStatus()
      .then(setNcmAuth)
      .catch(() => setNcmLoginMessage("无法获取网易云登录状态，请确认 Claudio 后端正在本机运行。"));
  }, []);

  useEffect(() => {
    if (!codexLoginPending) return;

    const poll = window.setInterval(async () => {
      try {
        const status = await api.getCodexOAuthStatus();
        setCodexOAuth(status);
        if (status.authenticated) {
          setCodexLoginPending(false);
          setCodexLoginMessage("ChatGPT OAuth 登录成功，现在可以直接使用 AI。");
        }
      } catch (error) {
        console.error("Codex OAuth status check failed:", error);
      }
    }, 2000);

    const timeout = window.setTimeout(() => {
      setCodexLoginPending(false);
      setCodexLoginMessage("登录仍未完成，可完成浏览器授权后刷新页面检查状态。");
    }, 120_000);

    return () => {
      window.clearInterval(poll);
      window.clearTimeout(timeout);
    };
  }, [codexLoginPending]);

  const updateSetting = useCallback((key: string, value: string) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
    pendingSettingsRef.current = { ...pendingSettingsRef.current, [key]: value };
    // Auto-save the accumulated patch with debounce.
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      const patch = pendingSettingsRef.current;
      pendingSettingsRef.current = {};
      setSaving(true);
      try {
        await api.putSettings(patch);
        setSaved(true);
        setTimeout(() => setSaved(false), 1500);
      } catch (err) {
        console.error("Auto-save failed:", err);
      } finally {
        setSaving(false);
      }
    }, 600);
  }, []);

  const toggleSetting = useCallback((key: string) => {
    const current = settings[key] ?? "true";
    updateSetting(key, current === "true" ? "false" : "true");
  }, [settings, updateSetting]);

  const updateLlmProvider = useCallback((provider: string) => {
    const defaults = LLM_DEFAULTS[provider] ?? { baseUrl: "", model: "" };
    updateSetting("llm_provider", provider);
    updateSetting("llm_base_url", defaults.baseUrl);
    updateSetting("llm_model", defaults.model);
  }, [updateSetting]);

  const startCodexLogin = useCallback(async () => {
    const isReauthentication = codexOAuth?.authenticated === true;
    setCodexLoginPending(true);
    setCodexLoginMessage("正在打开 ChatGPT OAuth 登录页面…");
    try {
      const result = await api.startCodexOAuthLogin();
      if (isReauthentication) {
        setCodexLoginPending(false);
        setCodexLoginMessage("已打开重新登录页面；当前 OAuth 会话在新授权完成前仍可使用。");
      } else {
        setCodexLoginMessage(result.message);
      }
    } catch (error) {
      setCodexLoginPending(false);
      setCodexLoginMessage(error instanceof Error ? error.message : "无法启动 Codex OAuth");
    }
  }, [codexOAuth?.authenticated]);

  const stopNcmQrPolling = useCallback(() => {
    ncmQrKeyRef.current = null;
    ncmQrDeadlineRef.current = null;
    if (ncmPollTimerRef.current !== null) {
      window.clearTimeout(ncmPollTimerRef.current);
      ncmPollTimerRef.current = null;
    }
    if (ncmPollTimeoutRef.current !== null) {
      window.clearTimeout(ncmPollTimeoutRef.current);
      ncmPollTimeoutRef.current = null;
    }
  }, []);

  const refreshNcmAuthStatus = useCallback(async () => {
    try {
      const status = await api.getNcmAuthStatus();
      if (!ncmUnmountedRef.current) setNcmAuth(status);
    } catch {
      if (!ncmUnmountedRef.current) {
        setNcmLoginMessage("无法获取网易云登录状态，请确认 Claudio 后端正在本机运行。");
      }
    }
  }, []);

  const expireNcmQrSession = useCallback((key: string) => {
    if (ncmUnmountedRef.current || ncmQrKeyRef.current !== key) return;
    stopNcmQrPolling();
    setNcmQrSession(null);
    setNcmQrStatus("expired");
    setNcmLoginMessage("二维码已过期，请刷新后重新扫码。");
  }, [stopNcmQrPolling]);

  const scheduleNcmQrCheck = useCallback((key: string) => {
    if (ncmUnmountedRef.current || ncmQrKeyRef.current !== key) return;

    const deadline = ncmQrDeadlineRef.current;
    if (deadline === null || Date.now() >= deadline) {
      expireNcmQrSession(key);
      return;
    }

    ncmPollTimerRef.current = window.setTimeout(async () => {
      ncmPollTimerRef.current = null;
      if (ncmUnmountedRef.current || ncmQrKeyRef.current !== key) return;
      if (ncmQrDeadlineRef.current === null || Date.now() >= ncmQrDeadlineRef.current) {
        expireNcmQrSession(key);
        return;
      }

      try {
        const result = await api.checkNcmQrLogin(key);
        if (ncmUnmountedRef.current || ncmQrKeyRef.current !== key) return;
        if (ncmQrDeadlineRef.current === null || Date.now() >= ncmQrDeadlineRef.current) {
          expireNcmQrSession(key);
          return;
        }

        setNcmQrStatus(result.state);
        if (result.code === 800) {
          expireNcmQrSession(key);
          return;
        }
        if (result.code === 803) {
          stopNcmQrPolling();
          setNcmQrSession(null);
          setNcmLoginMessage("网易云登录成功。");
          setNcmAuth(result.account ?? null);
          await refreshNcmAuthStatus();
          return;
        }

        setNcmLoginMessage(result.code === 802
          ? "已扫码，请在网易云音乐 App 中确认登录。"
          : "请使用网易云音乐 App 扫描二维码。");
        scheduleNcmQrCheck(key);
      } catch {
        if (ncmUnmountedRef.current || ncmQrKeyRef.current !== key) return;
        stopNcmQrPolling();
        setNcmQrStatus("network-error");
        setNcmLoginMessage("无法检查扫码状态，请确认 Claudio 后端正在本机运行后重新生成二维码。");
      }
    }, Math.min(2_000, deadline - Date.now()));
  }, [expireNcmQrSession, refreshNcmAuthStatus, stopNcmQrPolling]);

  const startNcmQrLogin = useCallback(async () => {
    const generation = ncmQrGenerationRef.current + 1;
    ncmQrGenerationRef.current = generation;
    stopNcmQrPolling();
    setNcmQrStarting(true);
    setNcmQrSession(null);
    setNcmQrStatus("idle");
    setNcmLoginMessage("正在生成二维码…");

    try {
      const session = await api.startNcmQrLogin();
      if (ncmUnmountedRef.current || ncmQrGenerationRef.current !== generation) return;

      const deadline = Math.min(session.expiresAt, Date.now() + 120_000);
      ncmQrKeyRef.current = session.key;
      ncmQrDeadlineRef.current = deadline;
      setNcmQrSession(session);
      setNcmQrStatus("waiting");
      setNcmLoginMessage("请使用网易云音乐 App 扫描二维码。");
      ncmPollTimeoutRef.current = window.setTimeout(() => expireNcmQrSession(session.key), Math.max(0, deadline - Date.now()));
      scheduleNcmQrCheck(session.key);
    } catch {
      if (!ncmUnmountedRef.current && ncmQrGenerationRef.current === generation) {
        setNcmQrStatus("network-error");
        setNcmLoginMessage("无法生成二维码，请确认 Claudio 后端正在本机运行后重试。");
      }
    } finally {
      if (!ncmUnmountedRef.current && ncmQrGenerationRef.current === generation) {
        setNcmQrStarting(false);
      }
    }
  }, [expireNcmQrSession, scheduleNcmQrCheck, stopNcmQrPolling]);

  const logoutNcm = useCallback(async () => {
    ncmQrGenerationRef.current += 1;
    stopNcmQrPolling();
    setNcmQrSession(null);
    setNcmLogoutPending(true);
    setNcmLoginMessage("");
    try {
      const result = await api.logoutNcm();
      if (ncmUnmountedRef.current) return;
      setNcmAuth({ authenticated: false, configured: false });
      setNcmQrStatus("idle");
      setNcmLoginMessage(result.message || "已清除本机网易云登录。");
      await refreshNcmAuthStatus();
    } catch {
      if (!ncmUnmountedRef.current) {
        setNcmLoginMessage("无法退出本机网易云登录，请确认 Claudio 后端正在本机运行后重试。");
      }
    } finally {
      if (!ncmUnmountedRef.current) setNcmLogoutPending(false);
    }
  }, [refreshNcmAuthStatus, stopNcmQrPolling]);

  useEffect(() => {
    ncmUnmountedRef.current = false;
    return () => {
      ncmUnmountedRef.current = true;
      stopNcmQrPolling();
    };
  }, [stopNcmQrPolling]);

  const selectedLlmProvider = settings["llm_provider"] ?? "anthropic";

  // ── fields grouped by service ──
  const serviceFields: Record<string, Field[]> = {
    llm: [
      {
        key: "llm_provider",
        label: "Provider",
        sensitive: false,
        service: "llm",
        defaultValue: "anthropic",
        options: [
          { value: "anthropic", label: "Anthropic (Messages API Key)" },
          { value: "codex", label: "Codex (ChatGPT OAuth via local CLI)" },
          { value: "openai", label: "OpenAI (Responses API Key)" },
          { value: "openai-compatible", label: "OpenAI-compatible (Qwen / DeepSeek / Gateway)" },
        ],
      },
      { key: "llm_api_key", label: "API Key", sensitive: true, service: "llm", placeholder: "sk-...", hiddenFor: ["codex"] },
      { key: "llm_base_url", label: "Base URL", sensitive: false, service: "llm", placeholder: "https://api.openai.com", hiddenFor: ["codex"] },
      { key: "llm_model", label: "Model", sensitive: false, service: "llm", placeholder: "claude-… / gpt-… / qwen-… / deepseek-…" },
    ],
    ncm: [
      { key: "ncm_uid", label: "UID（高级兼容）", sensitive: false, service: "ncm", placeholder: "8751366627" },
    ],
    tts: [
      { key: "fish_audio_api_key", label: "API Key", sensitive: true, service: "tts" },
      { key: "fish_audio_voice_id", label: "Voice ID", sensitive: false, service: "tts" },
    ],
    weather: [
      { key: "openweather_api_key", label: "API Key", sensitive: true, service: "weather" },
      { key: "openweather_city", label: "City", sensitive: false, service: "weather", placeholder: "Shanghai" },
    ],
    calendar: [
      { key: "feishu_app_id", label: "App ID", sensitive: false, service: "calendar" },
      { key: "feishu_app_secret", label: "App Secret", sensitive: true, service: "calendar" },
    ],
  };

  return (
    <div className="main-inner">
      <div className="settings-page">
        <div className="ambient-mesh">
          <div className="ambient-blob ambient-blob-1" />
          <div className="ambient-blob ambient-blob-2" />
          <div className="ambient-blob ambient-blob-3" />
        </div>

        {/* ── Header ── */}
        <div className="settings-header">
          <h1 className="settings-title">{t("settingsTitle")}</h1>
          {(saving || saved) && (
            <span className={`settings-save-badge ${saved ? "saved" : "saving"}`}>
              {saved ? "✓ Saved" : "Saving…"}
            </span>
          )}
        </div>

        {/* ── Service Status ── */}
        <div className="settings-section">
          <div className="settings-section-title">🔌 {t("serviceStatus")}</div>
          <div className="status-grid">
            {Object.entries(SERVICE_META).map(([key, meta]) => {
              const status = health?.services?.[key] ?? "unknown";
              const isConnected = status === "connected";
              return (
                <div key={key} className={`status-card ${isConnected ? "connected" : "mock"}`}>
                  <span className="status-icon">{meta.icon}</span>
                  <div className="status-info">
                    <span className="status-label">{meta.label}</span>
                    <span className="status-value">
                      {isConnected
                        ? t("connected")
                        : status === "oauth-required"
                          ? "需要 Codex OAuth"
                          : t("mockMode")}
                    </span>
                  </div>
                  <div className="status-dot" />
                </div>
              );
            })}
          </div>
        </div>

        {/* ── API Configuration (grouped by service) ── */}
        <div className="settings-section">
          <div className="settings-section-title">🔑 {t("apiConfig")}</div>
          {Object.entries(serviceFields).map(([serviceKey, fields]) => {
            const meta = SERVICE_META[serviceKey];
            const svcStatus = health?.services?.[serviceKey] ?? "unknown";
            return (
              <div key={serviceKey} className="settings-group">
                <div className="settings-group-header">
                  <span className="settings-group-icon">{meta.icon}</span>
                  <span className="settings-group-label">{meta.label}</span>
                  <span className={`settings-group-badge ${svcStatus === "connected" ? "connected" : ""}`}>
                    {svcStatus === "connected" ? "✓" : "—"}
                  </span>
                </div>
                <div className="settings-group-body">
                  {serviceKey === "ncm" && (
                    <div className="ncm-auth-card">
                      {ncmAuth?.authenticated ? (
                        <>
                          <div className="ncm-auth-account">
                            {ncmAuth.avatarUrl ? (
                              <img className="ncm-auth-avatar" src={ncmAuth.avatarUrl} alt="网易云头像" />
                            ) : (
                              <span className="ncm-auth-avatar ncm-auth-avatar-fallback" aria-hidden="true">☁</span>
                            )}
                            <div>
                              <div className="ncm-auth-name">{ncmAuth.nickname || "网易云音乐用户"}</div>
                              {ncmAuth.userId && <div className="ncm-auth-uid">UID · {ncmAuth.userId}</div>}
                            </div>
                            <span className="ncm-auth-state connected">已登录</span>
                          </div>
                          <button
                            type="button"
                            className="ncm-auth-button secondary"
                            disabled={ncmLogoutPending}
                            onClick={logoutNcm}
                          >
                            {ncmLogoutPending ? "正在退出…" : "在 Claudio 中退出"}
                          </button>
                          <div className="setting-hint">仅清除本机 Claudio 的登录，不会影响网易云音乐在其他设备上的登录。</div>
                        </>
                      ) : (
                        <>
                          {ncmQrSession && (
                            <div className="ncm-qr-session">
                              <img className="ncm-qr-image" src={ncmQrSession.qrImage} alt="网易云音乐登录二维码" />
                              <div className="ncm-qr-copy">
                                <div className="ncm-auth-state">{ncmQrStatus === "scanned" ? "已扫码，等待确认" : "等待扫码"}</div>
                                <div className="setting-hint">打开网易云音乐 App，扫描二维码并确认登录。</div>
                              </div>
                            </div>
                          )}
                          {!ncmQrSession && ncmAuth === null && !ncmLoginMessage && (
                            <div className="setting-hint">正在检查网易云登录状态…</div>
                          )}
                          <button
                            type="button"
                            className="ncm-auth-button"
                            disabled={ncmQrStarting}
                            onClick={startNcmQrLogin}
                          >
                            {ncmQrStarting
                              ? "正在生成二维码…"
                              : ncmQrStatus === "expired" || ncmQrStatus === "network-error"
                                ? "刷新二维码"
                                : ncmQrSession
                                  ? "重新生成二维码"
                                  : "扫码登录网易云"}
                          </button>
                          {ncmLoginMessage && <div className={`setting-hint ncm-auth-message ${ncmQrStatus === "network-error" ? "error" : ""}`}>{ncmLoginMessage}</div>}
                          <div className="setting-hint">二维码与登录状态仅用于本机 Claudio，不会在浏览器存储中保存。</div>
                        </>
                      )}
                    </div>
                  )}
                  {fields
                    .filter((field) => !field.hiddenFor?.includes(selectedLlmProvider))
                    .map((field) => (
                    <div key={field.key} className="setting-field">
                      <label>{field.label}</label>
                      {field.options ? (
                        <select
                          className="setting-select"
                          value={settings[field.key] ?? field.defaultValue ?? field.options[0]?.value ?? ""}
                          onChange={(e) => {
                            if (field.key === "llm_provider") {
                              updateLlmProvider(e.target.value);
                            } else {
                              updateSetting(field.key, e.target.value);
                            }
                          }}
                        >
                          {field.options.map((option) => (
                            <option key={option.value} value={option.value}>{option.label}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type={field.sensitive ? "password" : "text"}
                          value={settings[field.key] ?? field.defaultValue ?? ""}
                          placeholder={field.placeholder ?? (field.sensitive ? t("notConfigured") : "")}
                          onChange={(e) => updateSetting(field.key, e.target.value)}
                          onFocus={() => {
                            if (field.sensitive && settings[field.key] === MASKED_SETTING) {
                              setSettings((prev) => ({ ...prev, [field.key]: "" }));
                            }
                          }}
                          spellCheck={false}
                        />
                      )}
                    </div>
                  ))}
                  {serviceKey === "llm" && selectedLlmProvider === "codex" && (
                    <div className="codex-oauth-card">
                      <div className="codex-oauth-status">
                        <span className={`codex-oauth-indicator ${codexOAuth?.authenticated ? "connected" : ""}`} />
                        <span>
                          {!codexOAuth?.available
                            ? "未检测到 Codex CLI"
                            : codexOAuth.authenticated
                              ? "已通过 ChatGPT OAuth 登录"
                              : "尚未登录 ChatGPT OAuth"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="codex-oauth-button"
                        disabled={codexLoginPending || !codexOAuth?.available}
                        onClick={startCodexLogin}
                      >
                        {codexLoginPending
                          ? "等待浏览器授权…"
                          : codexOAuth?.authenticated
                            ? "重新登录 ChatGPT"
                            : "使用 ChatGPT 登录"}
                      </button>
                      {codexLoginMessage && <div className="setting-hint">{codexLoginMessage}</div>}
                      <div className="setting-hint">
                        Claudio 仅调用本机 Codex CLI，不读取或保存 OAuth Token。
                      </div>
                    </div>
                  )}
                  {serviceKey === "llm" && (
                    <div className="setting-hint">Restart the server after changing AI provider settings.</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* ── Audio ── */}
        <div className="settings-section">
          <div className="settings-section-title">🎵 {t("audioSettings")}</div>
          <div className="settings-group">
            <div className="settings-group-body">
              <div className="setting-field">
                <label>{t("audioQuality")}</label>
                <select
                  className="setting-select"
                  value={settings["audio_quality"] ?? "128"}
                  onChange={(e) => updateSetting("audio_quality", e.target.value)}
                >
                  <option value="128">{t("qualityStandard")}</option>
                  <option value="320">{t("qualityHigh")}</option>
                  <option value="lossless">{t("qualityLossless")}</option>
                </select>
              </div>
              <div className="setting-field">
                <label>{t("ttsFreqLabel")}</label>
                <select
                  className="setting-select"
                  value={settings["tts_frequency"] ?? "always"}
                  onChange={(e) => updateSetting("tts_frequency", e.target.value)}
                >
                  <option value="always">Always</option>
                  <option value="first">First Only</option>
                  <option value="never">Never</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* ── Visualization ── */}
        <div className="settings-section">
          <div className="settings-section-title">🎨 {t("spectrumSettings")}</div>
          <div className="settings-group">
            <div className="settings-group-body">
              <div className="setting-field setting-toggle-row">
                <label>{t("spectrumEnabled")}</label>
                <button
                  className={`toggle-switch ${(settings["spectrum_enabled"] ?? "true") === "true" ? "on" : "off"}`}
                  onClick={() => toggleSetting("spectrum_enabled")}
                >
                  <span className="toggle-knob" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* ── AI ── */}
        <div className="settings-section">
          <div className="settings-section-title">🤖 {t("aiSettings")}</div>
          <div className="settings-group">
            <div className="settings-group-body">
              <div className="setting-field">
                <label>{t("aiLanguage")}</label>
                <select
                  className="setting-select"
                  value={settings["ai_language"] ?? "zh"}
                  onChange={(e) => updateSetting("ai_language", e.target.value)}
                >
                  <option value="zh">🇨🇳 中文</option>
                  <option value="en">🇺🇸 English</option>
                  <option value="ja">🇯🇵 日本語</option>
                </select>
              </div>
              <div className="setting-field setting-toggle-row">
                <label>{t("dailyRecommend")}</label>
                <button
                  className={`toggle-switch ${(settings["daily_recommend_enabled"] ?? "true") === "true" ? "on" : "off"}`}
                  onClick={() => toggleSetting("daily_recommend_enabled")}
                >
                  <span className="toggle-knob" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* ── About ── */}
        <div className="settings-section">
          <div className="settings-section-title">ℹ️ {t("about")}</div>
          <div className="about-card">
            <div className="about-logo">
              <span style={{ fontSize: 28 }}>🎵</span>
              <div>
                <div className="about-app-name">Claudio</div>
                <div className="about-app-desc">AI Radio · v1.0.0</div>
              </div>
            </div>
            <div className="about-rows">
              <div className="about-row">
                <span className="about-label">Stack</span>
                <span className="about-value">Fastify + React + SQLite + Multi-LLM</span>
              </div>
              <div className="about-row">
                <span className="about-label">GitHub</span>
                <a className="about-link" href="https://github.com/lexleizou/Claudio" target="_blank" rel="noopener noreferrer">
                  lexleizou/Claudio →
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
