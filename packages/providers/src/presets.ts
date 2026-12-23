import type { Kind, Profile } from "../../setup/src/types";

type Preset = Pick<Profile, "name" | "baseUrl" | "auth" | "format"> & {
  docs: string;
  env?: string;
};
export const presets: Record<Kind, Preset> = {
  openai: {
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    format: "responses",
    auth: "bearer",
    env: "OPENAI_API_KEY",
    docs: "https://platform.openai.com/api-keys",
  },
  anthropic: {
    name: "Anthropic (Claude)",
    baseUrl: "https://api.anthropic.com",
    format: "messages",
    auth: "x-api-key",
    env: "ANTHROPIC_API_KEY",
    docs: "https://platform.claude.com/settings/keys",
  },
  gemini: {
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com",
    format: "gemini",
    auth: "google",
    env: "GEMINI_API_KEY",
    docs: "https://aistudio.google.com/apikey",
  },
  meta: {
    name: "Meta",
    baseUrl: "https://api.meta.ai/v1",
    format: "chat",
    auth: "bearer",
    env: "OMEGA_MODEL_API_KEY",
    docs: "https://dev.meta.ai/",
  },
  openrouter: {
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    format: "chat",
    auth: "bearer",
    env: "OPENROUTER_API_KEY",
    docs: "https://openrouter.ai/settings/keys",
  },
  groq: {
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    format: "chat",
    auth: "bearer",
    env: "GROQ_API_KEY",
    docs: "https://console.groq.com/keys",
  },
  mistral: {
    name: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    format: "chat",
    auth: "bearer",
    env: "MISTRAL_API_KEY",
    docs: "https://console.mistral.ai/api-keys/",
  },
  ollama: {
    name: "Ollama",
    baseUrl: "http://localhost:11434/v1",
    format: "chat",
    auth: "none",
    docs: "https://docs.ollama.com/api/openai-chat-completions",
  },
  custom: {
    name: "Custom endpoint",
    baseUrl: "",
    format: "chat",
    auth: "bearer",
    docs: "",
  },
};
