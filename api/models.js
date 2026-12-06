import { PROVIDERS, keyFor, json } from "../lib/core.js";

let cache = {
  time: 0,
  data: null
};

function uniq(list) {
  return [...new Set(list.filter(Boolean))];
}

async function openaiModels(key, base) {
  const response = await fetch(base + "/models", {
    headers: {
      Authorization: "Bearer " + key
    }
  });

  if (!response.ok) {
    throw new Error("models failed");
  }

  const data = await response.json();

  return (data.data || []).map(item => item.id);
}

async function geminiModels(key) {
  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=" + key
  );

  if (!response.ok) {
    throw new Error("models failed");
  }

  const data = await response.json();

  return (data.models || [])
    .filter(model =>
      (model.supportedGenerationMethods || []).includes("generateContent")
    )
    .map(model =>
      String(model.name || "").replace("models/", "")
    );
}

function splitOpenAI(ids) {
  const text = ids
    .filter(id =>
      id.startsWith("gpt-") ||
      id.startsWith("o")
    )
    .filter(id =>
      !/image|audio|realtime|embedding|tts|whisper|moderation/.test(id)
    );

  const image = ids.filter(id =>
    id.includes("image")
  );

  return { text, image };
}

function splitGemini(ids) {
  const image = ids.filter(id =>
    id.includes("image")
  );

  const text = ids.filter(id =>
    !id.includes("image") &&
    !id.includes("embedding") &&
    !id.includes("tts") &&
    !id.includes("veo")
  );

  return { text, image };
}

function splitGrok(ids) {
  const text = ids.filter(id =>
    id.startsWith("grok") &&
    !id.includes("imagine")
  );

  const image = ids.filter(id =>
    id.includes("imagine") &&
    !id.includes("video")
  );

  return { text, image };
}

function splitDeepSeek(ids) {
  return {
    text: ids.filter(id =>
      id.startsWith("deepseek")
    ),
    image: []
  };
}

async function buildCatalog() {
  const catalog = {};

  for (const [name, config] of Object.entries(PROVIDERS)) {
    const key = keyFor(name);

    const entry = {
      id: name,
      label: config.label,
      enabled: Boolean(key),
      images: config.images,
      strong: config.strong,
      text: config.textFallback,
      imageModels: config.imageFallback,
      source: "fallback"
    };

    if (key) {
      try {
        let ids = [];

        if (name === "openai") {
          ids = await openaiModels(
            key,
            "https://api.openai.com/v1"
          );
        }

        if (name === "grok") {
          ids = await openaiModels(
            key,
            "https://api.x.ai/v1"
          );
        }

        if (name === "deepseek") {
          ids = await openaiModels(
            key,
            "https://api.deepseek.com"
          );
        }

        if (name === "gemini") {
          ids = await geminiModels(key);
        }

        const split =
          name === "openai"
            ? splitOpenAI(ids)
            : name === "gemini"
            ? splitGemini(ids)
            : name === "grok"
            ? splitGrok(ids)
            : splitDeepSeek(ids);

        if (split.text.length) {
          entry.text = uniq([
            ...config.textFallback.filter(id =>
              split.text.includes(id)
            ),
            ...split.text
          ]);

          entry.source = "live";
        }

        if (split.image.length) {
          entry.imageModels = uniq(split.image);
        }
      } catch {
        entry.source = "fallback";
      }
    }

    catalog[name] = entry;
  }

  return catalog;
}

export default async function handler(req, res) {
  const fresh =
    Date.now() - cache.time < 600000;

  if (!fresh || !cache.data) {
    cache = {
      time: Date.now(),
      data: await buildCatalog()
    };
  }

  json(res, 200, {
    providers: cache.data
  });
}
