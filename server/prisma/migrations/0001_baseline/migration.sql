-- CreateTable
CREATE TABLE "accounts_v2" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "username" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "real_name" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'staff',
    "phone" TEXT,
    "email" TEXT,
    "avatar_url" TEXT,
    "last_login_at" DATETIME,
    "last_login_ip" TEXT,
    "force_pwd_change" BOOLEAN NOT NULL DEFAULT true,
    "failed_login_count" INTEGER NOT NULL DEFAULT 0,
    "locked_until" DATETIME,
    "totp_secret" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "created_by" TEXT,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "roles" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "level" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "created_by" TEXT,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "permissions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "role_id" TEXT NOT NULL,
    "permission_id" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL,

    PRIMARY KEY ("role_id", "permission_id")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "account_id" TEXT NOT NULL,
    "role_id" TEXT NOT NULL,
    "assigned_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL,

    PRIMARY KEY ("account_id", "role_id")
);

-- CreateTable
CREATE TABLE "admin_sessions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "account_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "expires_at" DATETIME NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "account_id" TEXT,
    "username" TEXT,
    "action" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "target_type" TEXT,
    "target_id" TEXT,
    "action_ts" DATETIME NOT NULL,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "detail_json" TEXT,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "login_attempts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "username" TEXT,
    "ip_address" TEXT NOT NULL,
    "attempted_at" DATETIME NOT NULL,
    "success_flag" BOOLEAN NOT NULL DEFAULT false,
    "fail_reason" TEXT,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "captcha_challenges" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "answer_hash" TEXT NOT NULL,
    "ip_address" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" DATETIME NOT NULL,
    "consumed_at" DATETIME,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "settings" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "group" TEXT,
    "description" TEXT,
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" DATETIME NOT NULL,
    "updated_by" TEXT,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "system_backups" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "backup_type" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "storage_path" TEXT NOT NULL,
    "file_size_bytes" BIGINT NOT NULL,
    "checksum_sha256" TEXT,
    "status" TEXT NOT NULL DEFAULT 'completed',
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expired_at" DATETIME,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "data_migrations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "batch" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "executed_by" TEXT,
    "expected_row_count" INTEGER,
    "actual_row_count" INTEGER,
    "dry_run" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "executed_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "performers_db_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "staff_no" TEXT,
    "name" TEXT NOT NULL,
    "gender" TEXT,
    "birth_date" DATETIME,
    "phone" TEXT,
    "id_card_no" TEXT,
    "rank_grade" TEXT,
    "primary_role" TEXT,
    "hire_date" DATETIME,
    "employment_type" TEXT,
    "bank_account" TEXT,
    "bank_name" TEXT,
    "social_security_no" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "remark" TEXT,
    "avatar_url" TEXT,
    "review_status" TEXT NOT NULL DEFAULT 'approved',
    "review_feedback" TEXT,
    "agreed_salary" TEXT,
    "daily_rate" DECIMAL,
    "transport_type" TEXT,
    "travel_fee_amount" DECIMAL,
    "load_unload_participate" BOOLEAN NOT NULL DEFAULT true,
    "load_unload_deduct" DECIMAL NOT NULL DEFAULT 0,
    "regulations_confirmed" BOOLEAN NOT NULL DEFAULT false,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "plays" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "play_code" TEXT,
    "title" TEXT NOT NULL,
    "subtitle" TEXT,
    "genre" TEXT,
    "duration_minutes" INTEGER,
    "author" TEXT,
    "poster_url" TEXT,
    "images" TEXT,
    "synopsis" TEXT,
    "cast_summary" TEXT,
    "difficulty_level" TEXT,
    "is_hot" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "play_categories" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "note" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "play_casts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "play_id" TEXT NOT NULL,
    "performer_id" TEXT,
    "role_name" TEXT NOT NULL,
    "role_type" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "inventory_items" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sku" TEXT,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "spec_model" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "safety_stock" INTEGER,
    "unit" TEXT,
    "unit_price" DECIMAL,
    "location" TEXT,
    "status" TEXT NOT NULL DEFAULT 'in_stock',
    "borrower" TEXT,
    "expected_return_date" DATETIME,
    "last_check_date" DATETIME,
    "image_url" TEXT,
    "remark" TEXT,
    "updated_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "inventory_records" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "item_id" TEXT NOT NULL,
    "op_type" TEXT NOT NULL,
    "op_date" DATETIME NOT NULL,
    "quantity" INTEGER NOT NULL,
    "related_schedule_id" TEXT,
    "operator" TEXT,
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "content_v2" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "subtitle" TEXT,
    "cover_image" TEXT,
    "content_body" TEXT,
    "summary" TEXT,
    "publish_status" TEXT NOT NULL DEFAULT 'draft',
    "publish_date" DATETIME,
    "author_name" TEXT,
    "sort_weight" INTEGER NOT NULL DEFAULT 0,
    "view_count" INTEGER NOT NULL DEFAULT 0,
    "tags_json" TEXT,
    "extra_json" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "customers_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "customer_type" TEXT NOT NULL DEFAULT 'personal',
    "customer_name" TEXT NOT NULL,
    "organization" TEXT,
    "unified_social_code" TEXT,
    "contact_person" TEXT,
    "phone" TEXT NOT NULL,
    "backup_phone" TEXT,
    "wechat_id" TEXT,
    "email" TEXT,
    "region" TEXT,
    "address" TEXT,
    "source_channel" TEXT,
    "level" TEXT,
    "credit_level" TEXT,
    "total_orders_amount" DECIMAL,
    "total_orders_count" INTEGER,
    "remark" TEXT,
    "tags_json" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "first_contact_date" DATETIME,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "customer_contacts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "customer_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" TEXT,
    "phone" TEXT NOT NULL,
    "wechat_id" TEXT,
    "email" TEXT,
    "is_primary" BOOLEAN NOT NULL DEFAULT true,
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "customer_tags" (
    "customer_id" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "tagged_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL,

    PRIMARY KEY ("customer_id", "tag")
);

-- CreateTable
CREATE TABLE "appointments" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "appointment_no" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'website',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "customer_id" TEXT NOT NULL,
    "customer_name" TEXT NOT NULL,
    "customer_type" TEXT,
    "organization" TEXT,
    "phone" TEXT NOT NULL,
    "contact_person" TEXT,
    "preferred_start_date" DATETIME NOT NULL,
    "preferred_end_date" DATETIME,
    "performance_count" INTEGER NOT NULL DEFAULT 1,
    "schedule_id" TEXT,
    "ticket_count" INTEGER NOT NULL DEFAULT 1,
    "package_type" TEXT,
    "venue_province" TEXT,
    "venue_city" TEXT,
    "venue_district" TEXT,
    "venue_address" TEXT,
    "estimated_budget" DECIMAL,
    "total_performance_fee" DECIMAL,
    "deposit_amount" DECIMAL,
    "payment_terms" TEXT,
    "special_requirements" TEXT,
    "remark_internal" TEXT,
    "assigned_account_id" TEXT,
    "sms_verified_flag" BOOLEAN NOT NULL DEFAULT false,
    "source_channel" TEXT,
    "conversion_to_order_date" DATETIME,
    "converted_order_id" TEXT,
    "reject_reason" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "appointment_plays" (
    "appointment_id" TEXT NOT NULL,
    "play_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 1,
    "performance_date" DATETIME,
    "performance_time" TEXT,
    "note" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL,

    PRIMARY KEY ("appointment_id", "play_id")
);

-- CreateTable
CREATE TABLE "appointment_audit" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "appointment_id" TEXT NOT NULL,
    "action_type" TEXT NOT NULL,
    "action_ts" DATETIME NOT NULL,
    "operator_account_id" TEXT,
    "operator_name" TEXT,
    "from_status" TEXT,
    "to_status" TEXT,
    "remark" TEXT,
    "detail_json" TEXT,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "order_no" TEXT NOT NULL,
    "order_type" TEXT NOT NULL DEFAULT 'performance',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "customer_id" TEXT NOT NULL,
    "customer_name" TEXT NOT NULL,
    "organization" TEXT,
    "phone" TEXT,
    "appointment_id" TEXT,
    "order_date" DATETIME NOT NULL,
    "total_amount" DECIMAL NOT NULL DEFAULT 0,
    "discount_amount" DECIMAL DEFAULT 0,
    "final_amount" DECIMAL NOT NULL DEFAULT 0,
    "deposit_amount" DECIMAL DEFAULT 0,
    "paid_amount" DECIMAL DEFAULT 0,
    "invoice_title" TEXT,
    "tax_no" TEXT,
    "contract_no" TEXT,
    "contract_url" TEXT,
    "salesman_id" TEXT,
    "salesman_name" TEXT,
    "performance_start_date" DATETIME,
    "performance_end_date" DATETIME,
    "performance_count" INTEGER,
    "venue_full_address" TEXT,
    "special_requirements" TEXT,
    "internal_remark" TEXT,
    "cancellation_reason" TEXT,
    "cancelled_date" DATETIME,
    "cancelled_by" TEXT,
    "completed_date" DATETIME,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "order_id" TEXT NOT NULL,
    "item_type" TEXT NOT NULL,
    "play_id" TEXT,
    "item_name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_price" DECIMAL NOT NULL,
    "subtotal" DECIMAL NOT NULL,
    "performance_date" DATETIME,
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "fin_payments_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "order_id" TEXT NOT NULL,
    "pay_no" TEXT NOT NULL,
    "pay_date" DATETIME NOT NULL,
    "pay_channel" TEXT NOT NULL,
    "pay_type" TEXT NOT NULL DEFAULT 'in',
    "amount" DECIMAL NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CNY',
    "payer_account" TEXT,
    "payer_name" TEXT,
    "receiver_account" TEXT,
    "receiver_name" TEXT,
    "voucher_no" TEXT,
    "status" TEXT NOT NULL DEFAULT 'confirmed',
    "remark" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "order_refunds" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "order_id" TEXT NOT NULL,
    "refund_no" TEXT NOT NULL,
    "refund_date" DATETIME NOT NULL,
    "refund_channel" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "approved_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "schedules_v2" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "schedule_no" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "play_id" TEXT,
    "play_title" TEXT,
    "schedule_date_start" DATETIME NOT NULL,
    "schedule_date_end" DATETIME NOT NULL,
    "performance_time" TEXT,
    "venue_province" TEXT,
    "venue_city" TEXT,
    "venue_district" TEXT,
    "venue_address" TEXT,
    "audience_size" INTEGER,
    "ticket_capacity" INTEGER,
    "ticket_booked" INTEGER NOT NULL DEFAULT 0,
    "weather_forecast" TEXT,
    "actual_attendance" INTEGER,
    "fee_amount" DECIMAL,
    "cast_sheet_id" TEXT,
    "attendance_status" TEXT,
    "completed_date" DATETIME,
    "remark" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "order_roster_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "order_id" TEXT NOT NULL,
    "schedule_id" TEXT,
    "performer_id" TEXT,
    "name" TEXT NOT NULL,
    "id_card_no" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "role_name" TEXT NOT NULL,
    "perform_status" TEXT NOT NULL DEFAULT 'unconfirmed',
    "attendance_status" TEXT,
    "attendance_date" DATETIME,
    "attendance_remark" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "remark" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "schedule_venues" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "schedule_id" TEXT NOT NULL,
    "venue_name" TEXT NOT NULL,
    "contact_person" TEXT,
    "contact_phone" TEXT,
    "venue_type" TEXT,
    "capacity" INTEGER,
    "stage_size" TEXT,
    "equipment" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "cast_sheets_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sheet_no" TEXT NOT NULL,
    "schedule_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "lock_flag" BOOLEAN NOT NULL DEFAULT false,
    "play_id" TEXT,
    "play_title" TEXT,
    "performance_date" DATETIME NOT NULL,
    "performance_time" TEXT,
    "venue_full" TEXT,
    "director_name" TEXT,
    "conductor_name" TEXT,
    "stage_manager_name" TEXT,
    "crewNote" TEXT,
    "version_number" INTEGER NOT NULL DEFAULT 1,
    "confirmed_by" TEXT,
    "confirmed_at" DATETIME,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    "deleted_by" TEXT,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "cast_sheet_versions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cast_sheet_id" TEXT NOT NULL,
    "version_number" INTEGER NOT NULL,
    "change_type" TEXT NOT NULL,
    "snapshot_json" TEXT NOT NULL,
    "note" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "cast_sheet_crew" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cast_sheet_id" TEXT NOT NULL,
    "performer_id" TEXT,
    "performer_name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "role_name" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "attendance_type" TEXT,
    "wage_amount" DECIMAL,
    "note" TEXT,
    "source_type" TEXT,
    "source_ref_id" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "wage_rules_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "rank_grade" TEXT NOT NULL,
    "base_daily_standard" DECIMAL NOT NULL,
    "chief_role_allowance" DECIMAL NOT NULL,
    "supporting_role_base" DECIMAL NOT NULL,
    "ensemble_base" DECIMAL NOT NULL,
    "crew_band_base" DECIMAL NOT NULL,
    "tech_dancer_base" DECIMAL NOT NULL,
    "night_show_bonus" DECIMAL NOT NULL,
    "holiday_multiplier" DECIMAL NOT NULL DEFAULT 1.0,
    "transport_allowance" DECIMAL NOT NULL,
    "meal_allowance" DECIMAL NOT NULL,
    "full_attendance_bonus" DECIMAL NOT NULL,
    "performance_bonus_rate" DECIMAL NOT NULL,
    "effective_from_date" DATETIME NOT NULL,
    "effective_to_date" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "wage_batches_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "batch_no" TEXT NOT NULL,
    "wage_month" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "performance_count" INTEGER,
    "total_performers" INTEGER,
    "total_base_wage" DECIMAL NOT NULL DEFAULT 0,
    "total_allowance" DECIMAL NOT NULL DEFAULT 0,
    "total_bonus" DECIMAL NOT NULL DEFAULT 0,
    "total_deduction" DECIMAL NOT NULL DEFAULT 0,
    "total_net_pay" DECIMAL NOT NULL DEFAULT 0,
    "confirmed_by" TEXT,
    "confirmed_at" DATETIME,
    "posted_to_ledger" BOOLEAN NOT NULL DEFAULT false,
    "posted_at" DATETIME,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "wage_items_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "batch_id" TEXT NOT NULL,
    "performer_id" TEXT,
    "performer_name" TEXT NOT NULL,
    "staff_no" TEXT,
    "rank_grade" TEXT,
    "attendance_days" DECIMAL,
    "daily_rate" DECIMAL,
    "wage_mode" TEXT,
    "base_wage" DECIMAL NOT NULL DEFAULT 0,
    "chief_role_total" DECIMAL NOT NULL DEFAULT 0,
    "supporting_role_total" DECIMAL NOT NULL DEFAULT 0,
    "night_show_bonus" DECIMAL NOT NULL DEFAULT 0,
    "holiday_bonus" DECIMAL NOT NULL DEFAULT 0,
    "transport_allowance" DECIMAL NOT NULL DEFAULT 0,
    "meal_allowance" DECIMAL NOT NULL DEFAULT 0,
    "full_attendance_bonus" DECIMAL NOT NULL DEFAULT 0,
    "performance_bonus" DECIMAL NOT NULL DEFAULT 0,
    "other_allowance" DECIMAL NOT NULL DEFAULT 0,
    "other_allowance_note" TEXT,
    "social_insurance_deduct" DECIMAL NOT NULL DEFAULT 0,
    "housing_fund_deduct" DECIMAL NOT NULL DEFAULT 0,
    "tax_deduct" DECIMAL NOT NULL DEFAULT 0,
    "other_deduction" DECIMAL NOT NULL DEFAULT 0,
    "other_deduction_note" TEXT,
    "order_breakdown" TEXT,
    "loan_deduction" DECIMAL NOT NULL DEFAULT 0,
    "gross_pay" DECIMAL NOT NULL DEFAULT 0,
    "total_deduction" DECIMAL NOT NULL DEFAULT 0,
    "net_pay" DECIMAL NOT NULL DEFAULT 0,
    "review_status" TEXT NOT NULL DEFAULT 'pending',
    "reviewed_by" TEXT,
    "reviewed_at" DATETIME,
    "payslip_published" BOOLEAN NOT NULL DEFAULT false,
    "payslip_published_at" DATETIME,
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "fin_ledger_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "voucher_no" TEXT NOT NULL,
    "voucher_date" DATETIME NOT NULL,
    "voucher_type" TEXT NOT NULL,
    "voucher_category" TEXT,
    "summary" TEXT NOT NULL,
    "order_id" TEXT,
    "related_batch_id" TEXT,
    "debit_amount" DECIMAL NOT NULL DEFAULT 0,
    "credit_amount" DECIMAL NOT NULL DEFAULT 0,
    "balance_amount" DECIMAL NOT NULL DEFAULT 0,
    "offset_account" TEXT,
    "cash_flow_type" TEXT,
    "cash_flow_amount" DECIMAL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "maker_account_id" TEXT,
    "made_at" DATETIME,
    "checker_account_id" TEXT,
    "checked_at" DATETIME,
    "void_reason" TEXT,
    "voided_at" DATETIME,
    "voided_by" TEXT,
    "double_check_required" BOOLEAN NOT NULL DEFAULT false,
    "is_reconciled" BOOLEAN NOT NULL DEFAULT false,
    "reconciled_at" DATETIME,
    "attachment_urls" TEXT,
    "remark" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "travel_expense_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "expense_no" TEXT NOT NULL,
    "performer_id" TEXT NOT NULL,
    "performer_name" TEXT NOT NULL,
    "schedule_id" TEXT,
    "order_id" TEXT,
    "schedule_date" DATETIME,
    "expense_date" DATETIME NOT NULL,
    "transport_type" TEXT,
    "amount" DECIMAL NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "remark" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "load_unload_records_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "performer_id" TEXT NOT NULL,
    "performer_name" TEXT NOT NULL,
    "record_date" DATETIME NOT NULL,
    "record_type" TEXT NOT NULL,
    "attend" BOOLEAN NOT NULL DEFAULT true,
    "remark" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "employee_loans_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "loan_no" TEXT NOT NULL,
    "performer_id" TEXT NOT NULL,
    "performer_name" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "loan_date" DATETIME NOT NULL,
    "reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reject_reason" TEXT,
    "repaid_amount" DECIMAL NOT NULL DEFAULT 0,
    "repaid_date" DATETIME,
    "approved_by" TEXT,
    "approved_at" DATETIME,
    "remark" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "fin_invoices_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "invoice_no" TEXT NOT NULL,
    "invoice_type" TEXT NOT NULL,
    "order_id" TEXT,
    "issue_date" DATETIME NOT NULL,
    "title" TEXT NOT NULL,
    "tax_no" TEXT,
    "address" TEXT,
    "bank_info" TEXT,
    "total_amount" DECIMAL NOT NULL,
    "tax_amount" DECIMAL NOT NULL DEFAULT 0,
    "items_json" TEXT,
    "status" TEXT NOT NULL DEFAULT 'issued',
    "red_flag" BOOLEAN NOT NULL DEFAULT false,
    "original_invoice_id" TEXT,
    "issued_by" TEXT,
    "pdf_url" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "fin_recons_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "recon_no" TEXT NOT NULL,
    "recon_month" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "book_balance" DECIMAL NOT NULL,
    "bank_balance" DECIMAL NOT NULL,
    "recon_difference" DECIMAL NOT NULL DEFAULT 0,
    "recon_status" TEXT NOT NULL DEFAULT 'draft',
    "matched_count" INTEGER,
    "unmatched_count" INTEGER,
    "items_json" TEXT,
    "reconciled_by" TEXT,
    "reconciled_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "fin_debts_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "debt_no" TEXT NOT NULL,
    "debt_type" TEXT NOT NULL,
    "order_id" TEXT,
    "customer_id" TEXT,
    "customer_name" TEXT,
    "original_amount" DECIMAL NOT NULL,
    "paid_amount" DECIMAL NOT NULL DEFAULT 0,
    "remaining_amount" DECIMAL NOT NULL,
    "due_date" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'outstanding',
    "last_reminded_at" DATETIME,
    "remind_count" INTEGER DEFAULT 0,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "attendance_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "staff_id" TEXT NOT NULL,
    "staff_name" TEXT NOT NULL,
    "attendance_month" TEXT NOT NULL,
    "attendance_date" DATETIME NOT NULL,
    "attendance_type" TEXT NOT NULL,
    "schedule_id" TEXT,
    "check_in_time" DATETIME,
    "check_out_time" DATETIME,
    "work_hours" DECIMAL,
    "overtime_hours" DECIMAL,
    "location_gps" TEXT,
    "remark" TEXT,
    "approve_status" TEXT DEFAULT 'approved',
    "approved_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "attendance_punch_records" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "attendance_id" TEXT,
    "staff_id" TEXT NOT NULL,
    "staff_name" TEXT NOT NULL,
    "attendance_date" DATETIME NOT NULL,
    "punch_type" TEXT NOT NULL,
    "punch_time" DATETIME NOT NULL,
    "punch_source" TEXT,
    "location_gps" TEXT,
    "device_id" TEXT,
    "remark" TEXT,
    "image_url" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "leave_applications" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "staff_id" TEXT NOT NULL,
    "staff_name" TEXT NOT NULL,
    "leave_type" TEXT NOT NULL,
    "date_from" DATETIME NOT NULL,
    "date_to" DATETIME NOT NULL,
    "total_days" DECIMAL NOT NULL,
    "total_hours" DECIMAL,
    "reason" TEXT NOT NULL,
    "attachment_urls" TEXT,
    "approve_status" TEXT NOT NULL DEFAULT 'pending',
    "approver_id" TEXT,
    "approver_name" TEXT,
    "approved_at" DATETIME,
    "reject_reason" TEXT,
    "makeup_date" DATETIME,
    "makeup_att_id" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "overtime_records" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "staff_id" TEXT NOT NULL,
    "staff_name" TEXT NOT NULL,
    "overtime_date" DATETIME NOT NULL,
    "overtime_type" TEXT,
    "start_time" DATETIME,
    "end_time" DATETIME,
    "total_hours" DECIMAL NOT NULL,
    "schedule_id" TEXT,
    "reason" TEXT,
    "approve_status" TEXT NOT NULL DEFAULT 'pending',
    "approver_id" TEXT,
    "approved_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "employee_punch_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "performer_id" TEXT NOT NULL,
    "punch_date" DATETIME NOT NULL,
    "punch_type" TEXT NOT NULL,
    "gps_latitude" DECIMAL,
    "gps_longitude" DECIMAL,
    "gps_address" TEXT,
    "punch_time" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'normal',
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "wage_confirmation_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "wage_item_id" TEXT NOT NULL,
    "performer_id" TEXT NOT NULL,
    "confirm_status" TEXT NOT NULL DEFAULT 'pending',
    "confirm_type" TEXT NOT NULL DEFAULT 'receipt',
    "signature" TEXT,
    "remark" TEXT,
    "confirmed_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "qr_code_invite_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "qr_token" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "max_uses" INTEGER,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "expires_at" DATETIME,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "software_customers_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "customer_no" TEXT NOT NULL,
    "customer_type" TEXT NOT NULL DEFAULT 'organization',
    "customer_name" TEXT NOT NULL,
    "contact_person" TEXT,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "region" TEXT,
    "address" TEXT,
    "license_edition" TEXT,
    "license_years" INTEGER,
    "order_amount" DECIMAL,
    "receipt_account" TEXT NOT NULL,
    "receipt_qr_url" TEXT NOT NULL,
    "payer_unit" TEXT NOT NULL,
    "receipt_no" TEXT NOT NULL,
    "serial_no" TEXT NOT NULL,
    "machine_code" TEXT,
    "machine_code_status" TEXT NOT NULL DEFAULT 'pending',
    "machine_code_source" TEXT,
    "machine_code_at" DATETIME,
    "payment_status" TEXT NOT NULL DEFAULT 'unpaid',
    "payment_at" DATETIME,
    "payment_by" TEXT,
    "delivery_status" TEXT NOT NULL DEFAULT 'pending',
    "delivered_at" DATETIME,
    "delivery_note" TEXT,
    "current_step" TEXT NOT NULL DEFAULT 'customer_created',
    "status" TEXT NOT NULL DEFAULT 'active',
    "remark" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "software_machine_codes_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "customer_id" TEXT,
    "customer_no" TEXT,
    "machine_code" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'email',
    "mail_message_id" TEXT,
    "from_address" TEXT,
    "subject" TEXT,
    "raw_excerpt" TEXT,
    "match_status" TEXT NOT NULL DEFAULT 'unmatched',
    "linked_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "software_mail_messages_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "mailbox" TEXT NOT NULL DEFAULT '13893811313@163.com',
    "message_id" TEXT NOT NULL,
    "from_address" TEXT,
    "to_address" TEXT,
    "subject" TEXT,
    "body_text" TEXT,
    "received_at" DATETIME,
    "parsed_code" TEXT,
    "parsed_customer_no" TEXT,
    "linked_customer_id" TEXT,
    "parse_status" TEXT NOT NULL DEFAULT 'pending',
    "parse_error" TEXT,
    "source" TEXT NOT NULL DEFAULT 'imap',
    "processed_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "software_customer_flow_logs_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "customer_id" TEXT,
    "customer_no" TEXT,
    "node" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'done',
    "message" TEXT,
    "operator" TEXT,
    "detail_json" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "software_license_codes_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code_no" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "customer_id" TEXT,
    "customer_no" TEXT,
    "customer_name" TEXT,
    "license_customer_id" INTEGER NOT NULL,
    "machine_code" TEXT NOT NULL,
    "edition" INTEGER NOT NULL,
    "edition_name" TEXT NOT NULL,
    "days" INTEGER NOT NULL DEFAULT 0,
    "issue_day" INTEGER NOT NULL,
    "expiry_day" INTEGER NOT NULL,
    "expiry_date" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'issued',
    "sent_channel" TEXT,
    "sent_at" DATETIME,
    "activated_at" DATETIME,
    "void_at" DATETIME,
    "void_reason" TEXT,
    "remark" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "software_self_orders_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "order_no" TEXT NOT NULL,
    "machine_code" TEXT NOT NULL,
    "contact_email" TEXT NOT NULL,
    "contact_name" TEXT,
    "contact_phone" TEXT,
    "edition" INTEGER NOT NULL DEFAULT 2,
    "edition_name" TEXT NOT NULL DEFAULT '标准版',
    "days" INTEGER NOT NULL DEFAULT 365,
    "amount_fen" INTEGER NOT NULL,
    "pay_channel" TEXT NOT NULL DEFAULT 'wechat_native',
    "pay_status" TEXT NOT NULL DEFAULT 'pending',
    "pay_qr_content" TEXT,
    "pay_qr_url" TEXT NOT NULL DEFAULT '',
    "pay_txn_id" TEXT,
    "pay_ref" TEXT,
    "paid_at" DATETIME,
    "paid_confirm_by" TEXT,
    "claim_at" DATETIME,
    "issue_status" TEXT NOT NULL DEFAULT 'pending',
    "license_code_id" TEXT,
    "license_code" TEXT,
    "issue_attempts" INTEGER NOT NULL DEFAULT 0,
    "mail_status" TEXT NOT NULL DEFAULT 'pending',
    "mail_attempts" INTEGER NOT NULL DEFAULT 0,
    "mail_sent_at" DATETIME,
    "mail_message_id" TEXT,
    "last_error" TEXT,
    "next_retry_at" DATETIME,
    "alert_status" TEXT NOT NULL DEFAULT 'none',
    "alert_reason" TEXT,
    "client_ip" TEXT,
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "software_self_order_logs_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "order_id" TEXT NOT NULL,
    "order_no" TEXT,
    "node" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'info',
    "message" TEXT,
    "operator" TEXT,
    "detail_json" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_venues_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "venue_no" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "province" TEXT,
    "city" TEXT,
    "district" TEXT,
    "address" TEXT NOT NULL,
    "latitude" REAL,
    "longitude" REAL,
    "contact_name" TEXT,
    "contact_phone" TEXT,
    "facilities_json" TEXT,
    "transport_json" TEXT,
    "arrival_guide" TEXT,
    "capacity" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_events_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "event_no" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "subtitle" TEXT,
    "poster_url" TEXT,
    "description" TEXT,
    "organizer" TEXT,
    "contact_phone" TEXT,
    "free_flag" BOOLEAN NOT NULL DEFAULT false,
    "identity_required" BOOLEAN NOT NULL DEFAULT false,
    "fee_rate" DECIMAL NOT NULL DEFAULT 0.006,
    "split_rate" DECIMAL NOT NULL DEFAULT 1.0000,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_sessions_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "session_no" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "venue_id" TEXT,
    "start_at" DATETIME NOT NULL,
    "end_at" DATETIME NOT NULL,
    "doors_open_at" DATETIME,
    "sales_start_at" DATETIME,
    "sales_end_at" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'onsale',
    "layout_json" TEXT,
    "total_seats" INTEGER NOT NULL DEFAULT 0,
    "sold_seats" INTEGER NOT NULL DEFAULT 0,
    "held_seats" INTEGER NOT NULL DEFAULT 0,
    "row_version" INTEGER NOT NULL DEFAULT 0,
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_types_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "session_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price" DECIMAL NOT NULL DEFAULT 0,
    "inventory" INTEGER NOT NULL DEFAULT 0,
    "sold" INTEGER NOT NULL DEFAULT 0,
    "min_per_order" INTEGER NOT NULL DEFAULT 1,
    "max_per_order" INTEGER NOT NULL DEFAULT 6,
    "description" TEXT,
    "saleStatus" TEXT NOT NULL DEFAULT 'onsale',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_seats_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "session_id" TEXT NOT NULL,
    "area_code" TEXT NOT NULL,
    "area_name" TEXT,
    "row_label" TEXT NOT NULL,
    "seat_no" TEXT NOT NULL,
    "seat_label" TEXT NOT NULL,
    "ticket_type_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'available',
    "order_id" TEXT,
    "hold_token" TEXT,
    "hold_expire_at" DATETIME,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_orders_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "order_no" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "order_type" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'miniapp',
    "customer_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "id_card_masked" TEXT,
    "id_card_hash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending_payment',
    "total_amount" DECIMAL NOT NULL DEFAULT 0,
    "discount_amount" DECIMAL NOT NULL DEFAULT 0,
    "payable_amount" DECIMAL NOT NULL DEFAULT 0,
    "paid_amount" DECIMAL NOT NULL DEFAULT 0,
    "fee_amount" DECIMAL NOT NULL DEFAULT 0,
    "split_rate" DECIMAL NOT NULL DEFAULT 1.0000,
    "split_amount" DECIMAL NOT NULL DEFAULT 0,
    "net_amount" DECIMAL NOT NULL DEFAULT 0,
    "payment_method" TEXT,
    "transaction_id" TEXT,
    "paid_at" DATETIME,
    "cancelled_at" DATETIME,
    "expire_at" DATETIME NOT NULL,
    "remark" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_order_items_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "order_id" TEXT NOT NULL,
    "ticket_type_id" TEXT,
    "ticket_name" TEXT NOT NULL,
    "unit_price" DECIMAL NOT NULL DEFAULT 0,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "seat_labels" TEXT,
    "subtotal" DECIMAL NOT NULL DEFAULT 0,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_e_tickets_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ticket_no" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "seat_label" TEXT,
    "holder_name" TEXT NOT NULL,
    "holder_id_hash" TEXT,
    "qr_payload" TEXT NOT NULL,
    "sign" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'valid',
    "issued_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "used_at" DATETIME,
    "checked_by" TEXT,
    "gate" TEXT,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_check_ins_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ticket_no" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "checked_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "operator" TEXT NOT NULL,
    "gate" TEXT,
    "method" TEXT NOT NULL DEFAULT 'qr',
    "result" TEXT NOT NULL DEFAULT 'success',
    "remark" TEXT,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_finance_entries_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "order_no" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "event_id" TEXT,
    "entry_type" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL DEFAULT 0,
    "fee_amount" DECIMAL NOT NULL DEFAULT 0,
    "split_rate" DECIMAL NOT NULL DEFAULT 1.0000,
    "split_amount" DECIMAL NOT NULL DEFAULT 0,
    "net_amount" DECIMAL NOT NULL DEFAULT 0,
    "voucher_no" TEXT,
    "ledger_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error_message" TEXT,
    "synced_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_reconciles_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "period" TEXT NOT NULL,
    "order_count" INTEGER NOT NULL DEFAULT 0,
    "gross_amount" DECIMAL NOT NULL DEFAULT 0,
    "refund_amount" DECIMAL NOT NULL DEFAULT 0,
    "fee_amount" DECIMAL NOT NULL DEFAULT 0,
    "net_amount" DECIMAL NOT NULL DEFAULT 0,
    "split_amount" DECIMAL NOT NULL DEFAULT 0,
    "ledger_amount" DECIMAL NOT NULL DEFAULT 0,
    "diff_amount" DECIMAL NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'matched',
    "checked_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

-- CreateTable
CREATE TABLE "ticket_wx_users" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "openid" TEXT NOT NULL,
    "union_id" TEXT,
    "phone" TEXT,
    "nickname" TEXT,
    "avatar_url" TEXT,
    "session_key" TEXT,
    "platform" TEXT NOT NULL DEFAULT 'miniapp',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "last_login_at" DATETIME,
    "_ts" BIGINT NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "idx_acc_username" ON "accounts_v2"("username");

-- CreateIndex
CREATE INDEX "idx_acc_role_status" ON "accounts_v2"("role", "status");

-- CreateIndex
CREATE UNIQUE INDEX "idx_role_name" ON "roles"("name");

-- CreateIndex
CREATE UNIQUE INDEX "idx_perm_code" ON "permissions"("code");

-- CreateIndex
CREATE INDEX "idx_rp_role" ON "role_permissions"("role_id");

-- CreateIndex
CREATE UNIQUE INDEX "idx_sess_token" ON "admin_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "idx_sess_expires" ON "admin_sessions"("expires_at");

-- CreateIndex
CREATE INDEX "idx_audit_user_ts" ON "audit_logs"("account_id", "action_ts");

-- CreateIndex
CREATE INDEX "idx_login_ip_ts" ON "login_attempts"("ip_address", "attempted_at");

-- CreateIndex
CREATE INDEX "idx_captcha_exp" ON "captcha_challenges"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idx_sett_key" ON "settings"("key");

-- CreateIndex
CREATE INDEX "idx_sett_group" ON "settings"("group");

-- CreateIndex
CREATE INDEX "idx_backup_ts" ON "system_backups"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "idx_pf_staffno" ON "performers_db_v1"("staff_no");

-- CreateIndex
CREATE UNIQUE INDEX "idx_play_code" ON "plays"("play_code");

-- CreateIndex
CREATE UNIQUE INDEX "play_categories_name_key" ON "play_categories"("name");

-- CreateIndex
CREATE INDEX "idx_pc_play" ON "play_casts"("play_id");

-- CreateIndex
CREATE UNIQUE INDEX "idx_inv_sku" ON "inventory_items"("sku");

-- CreateIndex
CREATE INDEX "idx_inv_cat" ON "inventory_items"("category");

-- CreateIndex
CREATE INDEX "idx_invrec_item" ON "inventory_records"("item_id", "op_date");

-- CreateIndex
CREATE INDEX "idx_ct_type_status" ON "content_v2"("type", "publish_status", "publish_date");

-- CreateIndex
CREATE INDEX "idx_cust_name_org" ON "customers_v1"("customer_name", "organization");

-- CreateIndex
CREATE INDEX "idx_cust_phone" ON "customers_v1"("phone");

-- CreateIndex
CREATE INDEX "idx_cc_customer" ON "customer_contacts"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "idx_appt_no" ON "appointments"("appointment_no");

-- CreateIndex
CREATE INDEX "idx_appt_phone_status" ON "appointments"("phone", "status", "created_at");

-- CreateIndex
CREATE INDEX "idx_appt_status_date" ON "appointments"("status", "preferred_start_date");

-- CreateIndex
CREATE INDEX "idx_apptplay_appt" ON "appointment_plays"("appointment_id");

-- CreateIndex
CREATE INDEX "idx_apptplay_play" ON "appointment_plays"("play_id");

-- CreateIndex
CREATE INDEX "idx_apptaudit_aid" ON "appointment_audit"("appointment_id", "action_ts");

-- CreateIndex
CREATE UNIQUE INDEX "idx_order_no" ON "orders"("order_no");

-- CreateIndex
CREATE UNIQUE INDEX "orders_appointment_id_key" ON "orders"("appointment_id");

-- CreateIndex
CREATE INDEX "idx_order_status_date" ON "orders"("status", "order_date");

-- CreateIndex
CREATE INDEX "idx_order_customer" ON "orders"("customer_id");

-- CreateIndex
CREATE INDEX "idx_oi_order" ON "order_items"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "idx_pay_no" ON "fin_payments_v1"("pay_no");

-- CreateIndex
CREATE INDEX "idx_pay_order" ON "fin_payments_v1"("order_id", "pay_date");

-- CreateIndex
CREATE UNIQUE INDEX "idx_refund_no" ON "order_refunds"("refund_no");

-- CreateIndex
CREATE INDEX "idx_refund_order" ON "order_refunds"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "idx_sched_no" ON "schedules_v2"("schedule_no");

-- CreateIndex
CREATE INDEX "idx_sched_range" ON "schedules_v2"("schedule_date_start", "schedule_date_end", "status");

-- CreateIndex
CREATE INDEX "idx_sched_status" ON "schedules_v2"("status", "schedule_date_start");

-- CreateIndex
CREATE INDEX "idx_sched_order" ON "schedules_v2"("order_id");

-- CreateIndex
CREATE INDEX "idx_sched_play" ON "schedules_v2"("play_id");

-- CreateIndex
CREATE INDEX "idx_ros_order_status" ON "order_roster_v1"("order_id", "perform_status");

-- CreateIndex
CREATE INDEX "idx_ros_order_att" ON "order_roster_v1"("order_id", "attendance_status");

-- CreateIndex
CREATE INDEX "idx_ros_phone" ON "order_roster_v1"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "uk_ros_order_idcard" ON "order_roster_v1"("order_id", "id_card_no");

-- CreateIndex
CREATE INDEX "idx_sv_schedule" ON "schedule_venues"("schedule_id");

-- CreateIndex
CREATE UNIQUE INDEX "idx_cs_no" ON "cast_sheets_v1"("sheet_no");

-- CreateIndex
CREATE INDEX "idx_cs_schedule" ON "cast_sheets_v1"("schedule_id");

-- CreateIndex
CREATE INDEX "idx_csv_sheet" ON "cast_sheet_versions"("cast_sheet_id");

-- CreateIndex
CREATE INDEX "idx_csc_cs" ON "cast_sheet_crew"("cast_sheet_id");

-- CreateIndex
CREATE INDEX "idx_csc_source" ON "cast_sheet_crew"("source_type");

-- CreateIndex
CREATE UNIQUE INDEX "idx_wr_grade" ON "wage_rules_v1"("rank_grade");

-- CreateIndex
CREATE UNIQUE INDEX "idx_wb_batchno" ON "wage_batches_v1"("batch_no");

-- CreateIndex
CREATE INDEX "idx_wb_month" ON "wage_batches_v1"("wage_month");

-- CreateIndex
CREATE INDEX "idx_wi_batch" ON "wage_items_v1"("batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "idx_ledger_voucherno" ON "fin_ledger_v1"("voucher_no");

-- CreateIndex
CREATE INDEX "idx_ledger_voucher_date" ON "fin_ledger_v1"("voucher_date", "voucher_type");

-- CreateIndex
CREATE INDEX "idx_ledger_status_reconciled" ON "fin_ledger_v1"("status", "is_reconciled");

-- CreateIndex
CREATE UNIQUE INDEX "idx_te_expenseno" ON "travel_expense_v1"("expense_no");

-- CreateIndex
CREATE INDEX "idx_te_performer_date" ON "travel_expense_v1"("performer_id", "expense_date");

-- CreateIndex
CREATE INDEX "idx_te_schedule" ON "travel_expense_v1"("schedule_id");

-- CreateIndex
CREATE INDEX "idx_te_order" ON "travel_expense_v1"("order_id");

-- CreateIndex
CREATE INDEX "idx_te_date" ON "travel_expense_v1"("expense_date");

-- CreateIndex
CREATE INDEX "idx_lu_date" ON "load_unload_records_v1"("record_date");

-- CreateIndex
CREATE UNIQUE INDEX "idx_lu_performer_date_type" ON "load_unload_records_v1"("performer_id", "record_date", "record_type");

-- CreateIndex
CREATE UNIQUE INDEX "idx_el_loanno" ON "employee_loans_v1"("loan_no");

-- CreateIndex
CREATE INDEX "idx_el_performer_date" ON "employee_loans_v1"("performer_id", "loan_date");

-- CreateIndex
CREATE INDEX "idx_el_status" ON "employee_loans_v1"("status");

-- CreateIndex
CREATE UNIQUE INDEX "idx_inv_invoiceno" ON "fin_invoices_v1"("invoice_no");

-- CreateIndex
CREATE INDEX "idx_inv_order" ON "fin_invoices_v1"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "idx_recon_no" ON "fin_recons_v1"("recon_no");

-- CreateIndex
CREATE INDEX "idx_recon_month" ON "fin_recons_v1"("recon_month");

-- CreateIndex
CREATE UNIQUE INDEX "idx_debt_no" ON "fin_debts_v1"("debt_no");

-- CreateIndex
CREATE INDEX "idx_debt_cust_status" ON "fin_debts_v1"("customer_id", "status");

-- CreateIndex
CREATE INDEX "idx_att_month" ON "attendance_v1"("staff_id", "attendance_month", "attendance_type");

-- CreateIndex
CREATE INDEX "idx_att_schedule" ON "attendance_v1"("schedule_id");

-- CreateIndex
CREATE INDEX "idx_punch_staff" ON "attendance_punch_records"("staff_id", "attendance_date", "punch_type");

-- CreateIndex
CREATE INDEX "idx_leave_staff" ON "leave_applications"("staff_id", "date_from");

-- CreateIndex
CREATE INDEX "idx_ot_staff" ON "overtime_records"("staff_id", "overtime_date");

-- CreateIndex
CREATE INDEX "idx_punch_date" ON "employee_punch_v1"("punch_date");

-- CreateIndex
CREATE UNIQUE INDEX "uk_punch_day_type" ON "employee_punch_v1"("performer_id", "punch_date", "punch_type");

-- CreateIndex
CREATE INDEX "idx_wc_performer_status" ON "wage_confirmation_v1"("performer_id", "confirm_status");

-- CreateIndex
CREATE UNIQUE INDEX "uk_wage_confirm_type" ON "wage_confirmation_v1"("wage_item_id", "confirm_type");

-- CreateIndex
CREATE UNIQUE INDEX "idx_qr_token" ON "qr_code_invite_v1"("qr_token");

-- CreateIndex
CREATE UNIQUE INDEX "uk_swc_no" ON "software_customers_v1"("customer_no");

-- CreateIndex
CREATE UNIQUE INDEX "uk_swc_receipt_no" ON "software_customers_v1"("receipt_no");

-- CreateIndex
CREATE UNIQUE INDEX "uk_swc_serial_no" ON "software_customers_v1"("serial_no");

-- CreateIndex
CREATE UNIQUE INDEX "uk_swc_machine_code" ON "software_customers_v1"("machine_code");

-- CreateIndex
CREATE INDEX "idx_swc_name" ON "software_customers_v1"("customer_name");

-- CreateIndex
CREATE INDEX "idx_swc_phone" ON "software_customers_v1"("phone");

-- CreateIndex
CREATE INDEX "idx_swc_pay" ON "software_customers_v1"("payment_status");

-- CreateIndex
CREATE INDEX "idx_swc_mc" ON "software_customers_v1"("machine_code_status");

-- CreateIndex
CREATE INDEX "idx_swc_step" ON "software_customers_v1"("current_step");

-- CreateIndex
CREATE INDEX "idx_swmc_code" ON "software_machine_codes_v1"("machine_code");

-- CreateIndex
CREATE INDEX "idx_swmc_cust" ON "software_machine_codes_v1"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "uk_swmm_message_id" ON "software_mail_messages_v1"("message_id");

-- CreateIndex
CREATE INDEX "idx_swmm_status" ON "software_mail_messages_v1"("parse_status");

-- CreateIndex
CREATE INDEX "idx_swmm_cust" ON "software_mail_messages_v1"("linked_customer_id");

-- CreateIndex
CREATE INDEX "idx_swfl_cust_ts" ON "software_customer_flow_logs_v1"("customer_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "uk_slc_code_no" ON "software_license_codes_v1"("code_no");

-- CreateIndex
CREATE UNIQUE INDEX "uk_slc_code" ON "software_license_codes_v1"("code");

-- CreateIndex
CREATE INDEX "idx_slc_status" ON "software_license_codes_v1"("status");

-- CreateIndex
CREATE INDEX "idx_slc_customer" ON "software_license_codes_v1"("customer_id");

-- CreateIndex
CREATE INDEX "idx_slc_lcid" ON "software_license_codes_v1"("license_customer_id");

-- CreateIndex
CREATE INDEX "idx_slc_created" ON "software_license_codes_v1"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "uk_sso_order_no" ON "software_self_orders_v1"("order_no");

-- CreateIndex
CREATE INDEX "idx_sso_pay" ON "software_self_orders_v1"("pay_status");

-- CreateIndex
CREATE INDEX "idx_sso_issue" ON "software_self_orders_v1"("issue_status");

-- CreateIndex
CREATE INDEX "idx_sso_mail" ON "software_self_orders_v1"("mail_status");

-- CreateIndex
CREATE INDEX "idx_sso_mc" ON "software_self_orders_v1"("machine_code");

-- CreateIndex
CREATE INDEX "idx_ssol_order_ts" ON "software_self_order_logs_v1"("order_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "idx_tv_venueno" ON "ticket_venues_v1"("venue_no");

-- CreateIndex
CREATE INDEX "idx_tv_status" ON "ticket_venues_v1"("status");

-- CreateIndex
CREATE UNIQUE INDEX "idx_te_eventno" ON "ticket_events_v1"("event_no");

-- CreateIndex
CREATE INDEX "idx_te_type_status" ON "ticket_events_v1"("type", "status");

-- CreateIndex
CREATE UNIQUE INDEX "idx_ts_sessionno" ON "ticket_sessions_v1"("session_no");

-- CreateIndex
CREATE INDEX "idx_ts_event_start" ON "ticket_sessions_v1"("event_id", "start_at");

-- CreateIndex
CREATE INDEX "idx_tt_session_sort" ON "ticket_types_v1"("session_id", "sort_order");

-- CreateIndex
CREATE INDEX "idx_tseat_session_status" ON "ticket_seats_v1"("session_id", "status");

-- CreateIndex
CREATE INDEX "idx_tseat_hold_token" ON "ticket_seats_v1"("hold_token");

-- CreateIndex
CREATE UNIQUE INDEX "idx_tseat_unique" ON "ticket_seats_v1"("session_id", "area_code", "row_label", "seat_no");

-- CreateIndex
CREATE UNIQUE INDEX "idx_tord_orderno" ON "ticket_orders_v1"("order_no");

-- CreateIndex
CREATE INDEX "idx_tord_phone" ON "ticket_orders_v1"("phone", "created_at");

-- CreateIndex
CREATE INDEX "idx_tord_session_status" ON "ticket_orders_v1"("session_id", "status");

-- CreateIndex
CREATE INDEX "idx_tord_status_expire" ON "ticket_orders_v1"("status", "expire_at");

-- CreateIndex
CREATE INDEX "idx_toi_order" ON "ticket_order_items_v1"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "idx_tet_ticketno" ON "ticket_e_tickets_v1"("ticket_no");

-- CreateIndex
CREATE INDEX "idx_tet_order" ON "ticket_e_tickets_v1"("order_id");

-- CreateIndex
CREATE INDEX "idx_tet_session_status" ON "ticket_e_tickets_v1"("session_id", "status");

-- CreateIndex
CREATE INDEX "idx_tci_session" ON "ticket_check_ins_v1"("session_id", "checked_at");

-- CreateIndex
CREATE INDEX "idx_tci_ticket" ON "ticket_check_ins_v1"("ticket_no");

-- CreateIndex
CREATE INDEX "idx_tfe_status" ON "ticket_finance_entries_v1"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "idx_tfe_order_type" ON "ticket_finance_entries_v1"("order_id", "entry_type");

-- CreateIndex
CREATE UNIQUE INDEX "idx_tr_period" ON "ticket_reconciles_v1"("period");

-- CreateIndex
CREATE UNIQUE INDEX "idx_twx_openid" ON "ticket_wx_users"("openid");

-- CreateIndex
CREATE INDEX "idx_twx_unionid" ON "ticket_wx_users"("union_id");

-- CreateIndex
CREATE INDEX "idx_twx_phone" ON "ticket_wx_users"("phone");
