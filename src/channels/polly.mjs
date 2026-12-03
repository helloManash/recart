// ReCart Store Polly text to speech. Returns MP3 bytes, or null when Polly is off or unavailable
// (the phone page then speaks with the browser's own voices).

import { awsPost, loadCredentials } from "../llm/aws.mjs";

const VOICES = {
  ja: { VoiceId: "Kazuha", LanguageCode: "ja-JP" },
  en: { VoiceId: "Joanna", LanguageCode: "en-US" },
};

export class Polly {
  constructor(config) {
    this.config = config;
    this.cache = new Map(); // text -> Buffer, demo-sized
    this.lastError = null;
  }

  async synthesize(text, language = "en") {
    if (!this.config.pollyEnabled || this.config.llmMode === "template") return null;
    const key = `${language}:${text}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const credentials = await loadCredentials(this.config.awsProfile).catch(() => null);
    if (!credentials) return null;
    const voice = VOICES[language] || VOICES.en;
    try {
      const response = await awsPost({
        url: `https://polly.${this.config.awsRegion}.amazonaws.com/v1/speech`,
        region: this.config.awsRegion,
        service: "polly",
        credentials,
        accept: "audio/mpeg",
        timeoutMs: 10000,
        body: { OutputFormat: "mp3", Engine: "neural", Text: text.slice(0, 1500), ...voice },
      });
      if (!response.ok) {
        this.lastError = `Polly ${response.status}: ${(await response.text()).slice(0, 200)}`;
        return null;
      }
      const audio = Buffer.from(await response.arrayBuffer());
      if (this.cache.size > 200) this.cache.clear();
      this.cache.set(key, audio);
      this.lastError = null;
      return audio;
    } catch (error) {
      this.lastError = String(error.message || error);
      return null;
    }
  }
}
