-- 二期：场馆座位布局配置（区域/排/座模板），供场次一键生成座位池
ALTER TABLE "ticket_venues_v1" ADD COLUMN "layout_json" TEXT;
