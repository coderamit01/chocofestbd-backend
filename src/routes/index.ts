import { Router } from "express"
import { authRoutes } from "../modules/auth/auth.route";
import { userRoutes } from "../modules/user/user.route";
import { bannerRoutes } from "../modules/banner/banner.route";
import { brandRoutes } from "../modules/brand/brand.route";
import { categoryRoutes } from "../modules/category/category.route";
import { tagRoutes } from "../modules/tag/tag.route";
import { faqRoutes } from "../modules/faq/faq.route";
import { pageRoutes } from "../modules/page/page.route";
import { locationRoutes } from "../modules/location/location.route";
import { productRoutes } from "../modules/product/product.route";
import { wishlistRoutes } from "../modules/wishlist/wishlist.route";
import { deliveryZoneRoutes } from "../modules/deliveryZone/deliveryZone.route";
import { addressRoutes } from "../modules/address/address.route";
import { couponRoutes } from "../modules/coupon/coupon.route";
import { cartRoutes } from "../modules/cart/cart.route";
import { reviewRoutes } from "../modules/review/review.route";
import { orderRoutes } from "../modules/order/order.route";
import { collectionRoutes } from "../modules/collection/collection.route";
import { settingRoutes } from "../modules/setting/setting.route";
import { integrationRoutes } from "../modules/integration/integration.route";
import { analyticsRoutes } from "../modules/analytics/analytics.route";
import { courierRoutes } from "../modules/courier/courier.route";
import { notificationRoutes } from "../modules/notification/notification.route";
import { dashboardRoutes } from "../modules/dashboard/dashboard.route";
import { riderRoutes } from "../modules/rider/rider.route";
import { staffRoutes } from "../modules/staff/staff.route";


const router = Router();

router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/banners", bannerRoutes);
router.use("/brands", brandRoutes);
router.use("/categories", categoryRoutes);
router.use("/tags", tagRoutes);
router.use("/faqs", faqRoutes);
router.use("/pages", pageRoutes);
router.use("/locations", locationRoutes);
router.use("/products", productRoutes);
router.use("/wishlists", wishlistRoutes);
router.use("/delivery-zones", deliveryZoneRoutes);
router.use("/addresses", addressRoutes);
router.use("/coupons", couponRoutes);
router.use("/cart", cartRoutes);
router.use("/reviews", reviewRoutes);
router.use("/orders", orderRoutes);
router.use("/collections", collectionRoutes);
router.use("/settings", settingRoutes);
router.use("/integrations", integrationRoutes);
router.use("/analytics", analyticsRoutes);
router.use("/couriers", courierRoutes);
router.use("/notifications", notificationRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/rider", riderRoutes);
router.use("/staff", staffRoutes);


export const IndexRoutes = router;