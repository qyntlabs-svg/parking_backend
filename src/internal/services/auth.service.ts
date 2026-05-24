import jwt from "jsonwebtoken";
import axios from "axios";
import { AuthRepository } from "../repositories/auth.repository";
import { config } from "../config/config";
import { AppError } from "../../pkg/errors/app-error";

export class AuthService {
  constructor(private readonly authRepo: AuthRepository) {}

  /**
   * Verifies a MSG91 widget JWT access-token.
   * Calls MSG91's verifyAccessToken API server-side — auth key never leaves backend.
   */
  async verifyMsg91Token(accessToken: string) {
    if (!config.msg91AuthKey) {
      throw new AppError(500, "MSG91_NOT_CONFIGURED", "MSG91 auth key is not configured");
    }

    const authKey = config.msg91AuthKey.trim();

    console.log("MSG91 AUTH KEY LENGTH:", authKey.length);
    console.log("MSG91 ACCESS TOKEN:", accessToken);

    console.log("Sending to MSG91:", {
      authKeyLength: authKey.length,
      authKeyPrefix: authKey.slice(0, 6),
      accessTokenLength: accessToken.length,
      accessTokenValue: accessToken,
    });

    try {
      const response = await axios.post(
        "https://control.msg91.com/api/v5/widget/verifyAccessToken",
        {
          authkey: authKey,
          "access-token": accessToken,
        },
        {
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
        },
      );

      console.log("MSG91 RESPONSE:", JSON.stringify(response.data, null, 2));

      console.log("MSG91 FULL RESPONSE:", JSON.stringify(response.data));

      const result = response.data as {
        type?: string;
        message?: string;
        mobile?: string;
        data?: { mobile?: string; cc?: string };
      };

      if (result.type !== "success") {
        throw new AppError(
          400,
          "INVALID_OTP_TOKEN",
          result.message ?? "MSG91 token verification failed",
        );
      }

      // message field is sometimes the phone number, sometimes a text string — guard with regex
      const messageField =
        result.message && /^\d{10,15}$/.test(result.message) ? result.message : "";

      // Handle all known MSG91 response formats
      const rawMobile = result.mobile ?? result.data?.mobile ?? messageField ?? "";

      console.log(
        "MSG91 RAW MOBILE EXTRACTED:",
        rawMobile,
        "| mobile:",
        result.mobile,
        "| data.mobile:",
        result.data?.mobile,
        "| message:",
        result.message,
      );

      if (!rawMobile) {
        throw new AppError(400, "INVALID_OTP_TOKEN", "Could not extract phone from MSG91 response");
      }

      // Normalize: strip leading 91 country code if present
      const phone =
        rawMobile.startsWith("91") && rawMobile.length === 12 ? rawMobile.slice(2) : rawMobile;

      console.log("MSG91 VERIFIED PHONE:", phone);

      return this.loginOrCreateUser(phone);
    } catch (err: any) {
      if (err instanceof AppError) throw err;
      console.log(
        "MSG91 AXIOS ERROR FULL:",
        JSON.stringify(
          {
            status: err.response?.status,
            data: err.response?.data,
            message: err.message,
            code: err.code,
          },
          null,
          2,
        ),
      );
      throw new AppError(
        400,
        "MSG91_VERIFY_FAILED",
        err.response?.data?.message ?? err.message ?? "MSG91 verification request failed",
      );
    }
  }

  private async loginOrCreateUser(phone: string) {
    let user = await this.authRepo.findUserByPhone(phone);
    const isNewUser = !user;

    if (!user) {
      user = await this.authRepo.createUser(phone);
    }

    const partner = await this.authRepo.findPartnerByUserId(user.id);

    const roles: string[] = ["user"];
    if (user.role === "admin") {
      roles[0] = "admin";
    }
    if (partner && partner.kyc_status === "approved" && partner.is_active) {
      if (!roles.includes("partner")) roles.push("partner");
    }

    const token = jwt.sign(
      { id: user.id, phone: user.phone, role: user.role, roles },
      config.jwtSecret,
      { expiresIn: config.jwtExpiresIn as unknown as number },
    );

    return {
      token,
      user: { ...user, is_new_user: isNewUser, roles },
    };
  }
}
