import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";
import { config } from "../config.js";

/**
 * Embeddings run locally (ONNX, CPU). Document text never leaves this server to be
 * embedded, and there is no second AI vendor to trust with users' files.
 */
if (process.env.MODEL_CACHE_DIR) env.cacheDir = process.env.MODEL_CACHE_DIR;

let extractor: Promise<FeatureExtractionPipeline> | null = null;

function getExtractor(): Promise<FeatureExtractionPipeline> {
  extractor ??= pipeline("feature-extraction", config.EMBEDDING_MODEL, { dtype: "q8" }) as Promise<FeatureExtractionPipeline>;
  return extractor;
}

// BGE models are trained with this prefix on the query side only.
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

async function embed(texts: string[]): Promise<number[][]> {
  const fe = await getExtractor();
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 16) {
    const batch = texts.slice(i, i + 16);
    const t = await fe(batch, { pooling: "cls", normalize: true });
    out.push(...(t.tolist() as number[][]));
  }
  return out;
}

export const embedPassages = (texts: string[]) => embed(texts);
export const embedQuery = async (q: string) => (await embed([QUERY_PREFIX + q]))[0]!;
export const warmUpEmbeddings = () => getExtractor().then(() => undefined);

export const toVectorLiteral = (v: number[]) => `[${v.join(",")}]`;
