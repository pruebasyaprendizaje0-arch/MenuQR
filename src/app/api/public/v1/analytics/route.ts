import { NextResponse } from "next/server";
import { trackAnalyticsEvent, EventType } from "@/lib/analytics";
import { prismaTenant } from "@/lib/db";

export const dynamic = "force-dynamic";

const ALLOWED_EVENT_TYPES = new Set<EventType>([
  "SEARCH",
  "RESTAURANT_VIEW",
  "MENU_VIEW",
  "DISH_VIEW",
  "QR_SCAN",
  "WHATSAPP_CLICK",
  "LOCATION_CLICK",
]);

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { eventType, restaurantId, metadata } = body ?? {};

    if (typeof eventType !== "string" || !ALLOWED_EVENT_TYPES.has(eventType as EventType)) {
      return NextResponse.json({ success: false, error: "Invalid eventType" }, { status: 400 });
    }

    if (typeof restaurantId !== "string" || !restaurantId.trim()) {
      return NextResponse.json({ success: false, error: "Missing or invalid restaurantId" }, { status: 400 });
    }

    const cleanRestaurantId = restaurantId.trim();
    const existingRestaurant = await prismaTenant.restaurant.findUnique({
      where: { id: cleanRestaurantId },
      select: { id: true },
    });
    if (!existingRestaurant) {
      return NextResponse.json({ success: false, error: "Restaurant not found" }, { status: 404 });
    }

    const safeMetadata =
      metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? (metadata as Record<string, any>)
        : undefined;

    await trackAnalyticsEvent(eventType as EventType, cleanRestaurantId, safeMetadata);

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ success: false, error: "Failed to record analytics" }, { status: 500 });
  }
}
