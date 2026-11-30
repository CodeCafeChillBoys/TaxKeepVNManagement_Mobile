/** Chat tư vấn thuế với AI — BE /api/v1/tax-chat (field snake_case theo AI Service) */

export type TaxChatRating = 'like' | 'dislike';

export type TaxChatAskRequest = {
  question: string;
  /** Bỏ trống = phiên mới; AI tạo phiên và trả session_id */
  session_id?: string | null;
  /** Kỳ tính thuế áp dụng (ví dụ: 2026 cho luật mới hoặc 2025 cho quy định trước đó) */
  tax_year?: number | null;
};

export type TaxChatAskResponse = {
  session_id: string | null;
  question: string;
  answer: string;
  cached?: boolean;
};

export type TaxChatStreamEvent =
  | { event: 'start'; session_id: string }
  | { event: 'chunk'; text: string }
  | { event: 'done'; session_id: string };

export type TaxChatSessionsQuery = {
  limit?: number;
  skip?: number;
};

export type TaxChatSession = {
  id: string;
  user_id: string | null;
  /** Tiêu đề phiên chat (mặc định từ câu hỏi đầu, có thể đổi qua PATCH) */
  title: string;
  tax_year?: number | null;
  created_at: string;
  updated_at: string;
};

export type UpdateTaxChatSessionTitleRequest = {
  title: string;
};

export type TaxChatMessage = {
  id: string;
  session_id: string;
  role: 'user' | 'assistant';
  content: string;
  rating?: TaxChatRating | null;
  feedback_comment?: string | null;
  created_at: string;
};

export type TaxChatFeedbackRequest = {
  rating: TaxChatRating;
  feedback_text?: string | null;
};

export type TaxChatFeedbackResponse = {
  message: string;
  message_id: string;
  rating: TaxChatRating | string;
  feedback_text?: string | null;
};

export type TaxBracketDetail = {
  bracket: number;
  /** BE trả field 'range', AI Service trả 'range_desc' */
  range?: string;
  range_desc?: string;
  /** BE trả field 'rate', AI Service trả 'tax_rate_percent' */
  rate?: number;
  tax_rate_percent?: number;
  taxable_amount: number;
  tax_amount: number;
};

export type TaxCalculationRequest = {
  monthly_salary: number;
  dependents_count?: number;
  insurance_amount?: number | null;
  tax_year?: number | null;
  ot_salary?: number;
  ot_exempt_amount?: number;
  other_deductions?: number;
};

export type TaxCalculationResponse = {
  tax_year: number;
  monthly_salary: number;
  ot_salary: number;
  ot_exempt_amount: number;
  total_income: number;
  insurance_deduction: number;
  personal_deduction: number;
  dependents_count: number;
  dependents_deduction: number;
  other_deductions: number;
  total_deductions: number;
  assessable_income: number;
  bracket_details: TaxBracketDetail[];
  total_tax: number;
  net_income: number;
};
