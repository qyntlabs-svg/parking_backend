import { VehicleRepository } from "../repositories/vehicle.repository";
import { AppError } from "../../pkg/errors/app-error";

export class VehicleService {
  constructor(private readonly vehicleRepo: VehicleRepository) {}

  async list(userId: string) {
    return this.vehicleRepo.findAllByUser(userId);
  }

  async add(
    userId: string,
    fields: {
      registration_number: string;
      vehicle_type: string;
      nickname?: string;
      model?: string;
      color_hsl?: string;
      is_default?: boolean;
    },
  ) {
    const existing = await this.vehicleRepo.findByRegistration(
      fields.registration_number,
    );
    if (existing) {
      throw new AppError(
        409,
        "VEHICLE_ALREADY_EXISTS",
        "A vehicle with this registration number already exists",
      );
    }
    if (fields.is_default) {
      await this.vehicleRepo.clearDefault(userId);
    }
    return this.vehicleRepo.create(userId, fields);
  }

  async update(
    id: string,
    userId: string,
    fields: { nickname?: string; model?: string; color_hsl?: string },
  ) {
    const vehicle = await this.vehicleRepo.findById(id, userId);
    if (!vehicle)
      throw new AppError(
        404,
        "VEHICLE_NOT_FOUND",
        "No vehicle found with the provided ID",
      );
    return this.vehicleRepo.update(id, userId, fields);
  }

  async remove(id: string, userId: string) {
    const vehicle = await this.vehicleRepo.findById(id, userId);
    if (!vehicle)
      throw new AppError(
        404,
        "VEHICLE_NOT_FOUND",
        "No vehicle found with the provided ID",
      );
    const hasBookings = await this.vehicleRepo.hasActiveBookings(id);
    if (hasBookings) {
      throw new AppError(
        400,
        "VEHICLE_HAS_ACTIVE_BOOKINGS",
        "Cannot delete a vehicle that has active bookings",
      );
    }
    await this.vehicleRepo.softDelete(id, userId);
  }

  async setDefault(id: string, userId: string) {
    const vehicle = await this.vehicleRepo.findById(id, userId);
    if (!vehicle)
      throw new AppError(
        404,
        "VEHICLE_NOT_FOUND",
        "No vehicle found with the provided ID",
      );
    await this.vehicleRepo.clearDefault(userId);
    await this.vehicleRepo.setDefault(id, userId);
  }

  async toggleActive(id: string, userId: string, isActive: boolean) {
    const vehicle = await this.vehicleRepo.findById(id, userId);
    if (!vehicle)
      throw new AppError(
        404,
        "VEHICLE_NOT_FOUND",
        "No vehicle found with the provided ID",
      );
    return this.vehicleRepo.toggleActive(id, userId, isActive);
  }
}
