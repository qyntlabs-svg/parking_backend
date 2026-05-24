// Application configuration loaded from environment variables
// Never hardcode secrets — all sensitive values must come from env

interface Config {
  port: number;
  nodeEnv: string;
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  razorpayKeyId: string;
  razorpayKeySecret: string;
  corsOrigin: string;
  maxFileUploadBytes: number;
  defaultPageLimit: number;
  maxPageLimit: number;
  firebaseServiceAccountJson: string;
  msg91AuthKey: string;
  msg91WidgetId: string;
}

const required = (key: string): string => {
  const value = process.env[key];
  if (!value) throw new Error(`Missing required environment variable: ${key}`);
  return value;
};

export const config: Config = {
  port: parseInt(process.env.PORT || "3000", 10),
  nodeEnv: process.env.NODE_ENV || "development",
  supabaseUrl: required("SUPABASE_URL"),
  supabaseServiceRoleKey: required("SUPABASE_SERVICE_ROLE_KEY"),
  jwtSecret: required("JWT_SECRET"),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
  razorpayKeyId: required("RAZORPAY_KEY_ID"),
  razorpayKeySecret: required("RAZORPAY_KEY_SECRET"),
  corsOrigin: process.env.CORS_ORIGIN || "http://localhost:8081",
  maxFileUploadBytes: 5 * 1024 * 1024, // 5MB
  defaultPageLimit: 20,
  maxPageLimit: 100,
  firebaseServiceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? "",
  msg91AuthKey: process.env.MSG91_AUTH_KEY ?? "",
  msg91WidgetId: process.env.MSG91_WIDGET_ID ?? "",
};
