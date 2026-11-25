import { ProviderError } from "../errors";

/**
 * واجهة المزود الموحدة.
 * كل مزود (kie, cometapi) يطبّق هذه الواجهة.
 * الأخطاء تُرمى كـ ProviderError { status, message } ليُصنَّف لاحقًا.
 */

export interface ProviderImageInput {
  prompt: string;
  model: string; // providerModel
  aspect_ratio?: string;
  resolution?: string;
  background?: string;
  output_format?: string;
}

export interface ProviderVideoInput {
  prompt: string;
  model: string;
  image_url?: string;
  aspect_ratio?: string;
  resolution?: string;
  enable_audio?: boolean;
  duration?: number;
}

export type ProviderInput = ProviderImageInput | ProviderVideoInput;

export interface CreateTaskResult {
  providerTaskId: string;
}

export interface CheckTaskResult {
  status: "processing" | "completed" | "failed";
  urls?: string[];
  error?: string;
  progress?: number;
}

export interface ProviderAdapter {
  readonly id: string;
  /** مهمة غير متزامنة: تعيد providerTaskId */
  createTask(key: string, model: string, input: ProviderInput): Promise<CreateTaskResult>;
  /** صور متزامنة إن كان المزود يدعمها */
  createImageSync?(key: string, input: ProviderImageInput): Promise<{ urls: string[] }>;
  /** استعلام حالة مهمة جارية */
  checkTask(key: string, providerTaskId: string): Promise<CheckTaskResult>;
}

export { ProviderError };
