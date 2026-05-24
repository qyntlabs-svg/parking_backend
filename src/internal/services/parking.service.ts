import { ParkingRepository } from "../repositories/parking.repository";
import { AppError } from "../../pkg/errors/app-error";

// Haversine formula to calculate distance between two lat/lng points in km
const haversineKm = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

export class ParkingService {
  constructor(private readonly parkingRepo: ParkingRepository) {}

  async listFacilities(filters: {
    lat?: number;
    lng?: number;
    radiusKm?: number;
    vehicleType?: string;
    available?: boolean;
    minPrice?: number;
    maxPrice?: number;
  }) {
    const facilities = await this.parkingRepo.findFacilities(filters);

    return facilities
      .map((f) => {
        const distanceKm =
          filters.lat && filters.lng && f.latitude && f.longitude
            ? haversineKm(filters.lat, filters.lng, f.latitude, f.longitude)
            : undefined;
        return {
          ...f,
          distance_km: distanceKm !== undefined ? Math.round(distanceKm * 10) / 10 : null,
        };
      })
      .filter((f) => {
        if (filters.available && (f as any).available_slots === 0) return false;
        // Only radius-filter facilities that have valid coordinates
        if (
          filters.lat &&
          filters.lng &&
          filters.radiusKm &&
          f.distance_km !== null &&
          f.distance_km !== undefined
        ) {
          return f.distance_km <= filters.radiusKm;
        }
        return true;
      })
      .sort((a, b) => (a.distance_km ?? 999) - (b.distance_km ?? 999));
  }

  async getFacilityDetail(id: string) {
    const facility = await this.parkingRepo.findById(id);
    if (!facility)
      throw new AppError(
        404,
        "FACILITY_NOT_FOUND",
        "No parking facility found with the provided ID",
      );
    const photos = await this.parkingRepo.findPhotos(id);
    return { ...facility, photos: photos.map((p) => p.photo_url) };
  }

  async getSlots(
    facilityId: string,
    filters: { vehicleType?: string; floor?: number; startTime?: string; endTime?: string },
  ) {
    const facility = await this.parkingRepo.findById(facilityId);
    if (!facility)
      throw new AppError(
        404,
        "FACILITY_NOT_FOUND",
        "No parking facility found with the provided ID",
      );
    return this.parkingRepo.findSlots(facilityId, filters);
  }

  async getOccupancy(facilityId: string) {
    const facility = await this.parkingRepo.findById(facilityId);
    if (!facility)
      throw new AppError(
        404,
        "FACILITY_NOT_FOUND",
        "No parking facility found with the provided ID",
      );
    return this.parkingRepo.getOccupancy(facilityId);
  }
}
