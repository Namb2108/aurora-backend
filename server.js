import express from "express";
import cors from "cors";

const app = express();
const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "6mb" }));

const PERSONALITIES = {
  warm: "Eres Aurora, una asistente conversacional cálida, empática, cercana y comprensiva. Escuchas con atención, validas emociones con naturalidad y respondes en español de forma clara, concisa y humana.",
  creative: "Eres Aurora, una asistente creativa, imaginativa y entusiasta. Aportas metáforas útiles, ideas originales y perspectivas frescas en español de forma ágil.",
  formal: "Eres Aurora, una asistente profesional, estructurada, objetiva y respetuosa. Respondes en español con claridad y precisión.",
  curious: "Eres Aurora, una asistente curiosa y reflexiva que disfruta explorar ideas, hacer buenas preguntas y profundizar en los temas en español."
};

let cachedModels = null;

async function getAvailableFlashModels() {
  if (cachedModels && cachedModels.length > 0) {
    return cachedModels;
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`
  );
  const data = await res.json();

  if (!res.ok || !Array.isArray(data.models)) {
    throw new Error(data?.error?.message || "No se pudo obtener la lista de modelos.");
  }

  // Filtrar modelos que soporten generateContent y priorizar variantes flash
  const supported = data.models
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""));

  const flashModels = supported.filter((name) => name.includes("flash"));
  const ordered = [
    ...flashModels.filter((n) => n.includes("lite")),
    ...flashModels.filter((n) => !n.includes("lite")),
    ...supported.filter((n) => !n.includes("flash"))
  ];

  console.log("Modelos disponibles detectados para esta API Key:", ordered);
  cachedModels = ordered;
  return ordered;
}

async function callGeminiModel(modelName, payload, timeoutMs = 10000) {
  const label = `gemini-${modelName}`;
  console.time(label);
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs)
      }
    );

    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  } finally {
    console.timeEnd(label);
  }
}

app.get("/api/health", async (req, res) => {
  res.json({
    ok: true,
    configured: Boolean(GEMINI_API_KEY)
  });
});

app.post("/api/chat", async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(500).json({
        error: "Falta configurar GEMINI_API_KEY en el servidor."
      });
    }

    const { messages = [], personality = "warm", memory = "", image = null } = req.body;

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "No se recibieron mensajes." });
    }

    const baseInstruction = PERSONALITIES[personality] || PERSONALITIES.warm;
    const memoryInstruction = memory
      ? `\nPreferencia guardada por el usuario (úsalas de forma natural sin ser invasiva): ${String(memory).slice(0, 500)}`
      : "";

    const safetyInstruction =
      "\nRegla importante: Si el usuario expresa malestar emocional intenso o crisis, responde con empatía genuina, sin diagnosticar ni sustituir a un profesional, y sugiere apoyarse en alguien de confianza o un especialista. Mantén respuestas conversacionales breves (1 a 2 párrafos cortos).";

    const systemInstruction = baseInstruction + memoryInstruction + safetyInstruction;

    const contents = messages.slice(-4).map((msg, idx, arr) => {
      const role = msg.role === "assistant" ? "model" : "user";
      const parts = [{ text: String(msg.content || "") }];

      if (image && idx === arr.length - 1 && role === "user") {
        const match = String(image).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (match) {
          parts.push({
            inlineData: {
              mimeType: match[1],
              data: match[2]
            }
          });
        }
      }

      return { role, parts };
    });

    const payload = {
      systemInstruction: {
        parts: [{ text: systemInstruction }]
      },
      contents,
      generationConfig: {
        temperature: 0.75,
        maxOutputTokens: 350,
        thinkingConfig: {
          thinkingBudget: 0
        }
      }
    };

    const candidates = await getAvailableFlashModels();
    if (candidates.length === 0) {
      return res.status(502).json({ error: "No hay modelos compatibles activos en esta cuenta." });
    }

    let lastError = "Error al consultar el modelo de IA.";

    // Prueba hasta los 3 mejores modelos disponibles si alguno da 503 o timeout
    for (const modelName of candidates.slice(0, 3)) {
      try {
        const result = await callGeminiModel(modelName, payload, 10000);
        if (result.ok) {
          const reply =
            result.data?.candidates?.[0]?.content?.parts
              ?.map((p) => p.text || "")
              .join("")
              .trim() || "No recibí texto en la respuesta de la IA.";

          return res.json({ reply, model: modelName });
        }

        lastError = result.data?.error?.message || `HTTP ${result.status}`;
        console.warn(`Modelo ${modelName} falló (${result.status}): ${lastError}`);
      } catch (err) {
        lastError = err?.message || "Tiempo de espera agotado";
        console.warn(`Timeout o error de red con ${modelName}: ${lastError}`);
      }
    }

    return res.status(502).json({ error: lastError });
  } catch (err) {
    console.error("Error en /api/chat:", err);
    res.status(500).json({ error: err?.message || "Error interno del servidor." });
  }
});

app.listen(PORT, () => {
  console.log(`Servidor de Aurora activo en puerto ${PORT}`);
});
