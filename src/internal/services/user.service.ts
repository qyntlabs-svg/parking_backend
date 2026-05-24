import { SupabaseClient } from "@supabase/supabase-js";
import { UserRepository } from "../repositories/user.repository";
import { AppError } from "../../pkg/errors/app-error";
import { config } from "../config/config";

const ALLOWED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
];

export class UserService {
  constructor(
    private readonly userRepo: UserRepository,
    private readonly db: SupabaseClient,
  ) {}

  async getProfile(userId: string) {
    const user = await this.userRepo.findById(userId);
    if (!user) throw new AppError(404, "USER_NOT_FOUND", "User not found");
    return user;
  }

  async updateProfile(
    userId: string,
    fields: { name?: string; email?: string; city?: string },
  ) {
    return this.userRepo.update(userId, fields);
  }

  async uploadAvatar(userId: string, file: Express.Multer.File) {
    if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
      throw new AppError(
        400,
        "INVALID_FILE",
        "File must be an image under 5MB",
      );
    }
    if (file.size > config.maxFileUploadBytes) {
      throw new AppError(
        400,
        "INVALID_FILE",
        "File must be an image under 5MB",
      );
    }

    const ext = file.originalname.split(".").pop();
    const path = `avatars/${userId}.${ext}`;

    const { error } = await this.db.storage
      .from("user-assets")
      .upload(path, file.buffer, { contentType: file.mimetype, upsert: true });

    if (error) throw error;

    const { data } = this.db.storage.from("user-assets").getPublicUrl(path);
    await this.userRepo.updateAvatar(userId, data.publicUrl);

    return { avatar_url: data.publicUrl };
  }
}
