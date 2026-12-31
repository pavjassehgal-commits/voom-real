/**
 * Every reviewed migration, in apply order, with the SHA-256 of its exact bytes.
 *
 * One list for the whole suite. A migration that is new, missing, renamed or
 * edited after review fails every test that calls assertReviewedMigrations().
 * Adding a line here is the deliberate act of reviewing a migration; an
 * existing line never changes, because an applied migration never changes.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

const DIR = new URL("../../supabase/migrations/", import.meta.url);

export const REVIEWED_MIGRATIONS = {
  "0001_profiles_and_businesses.sql": "961fdffc820b3694b6148c6596c480846359eafe618c1a518ee4bf23140f8bfb",
  "0002_mara_ai.sql": "5d9a509441858d4433c4bbe31cf5a95b894734f0ce2f81a558060d2cfb3daae6",
  "0003_mara_internal_tools.sql": "0e4691d633aa15b207045b887f852f369ea3854f50ba7086441f56e70a4646a7",
  "0004_instagram_integration.sql": "8fb83fb0d08b2f1b24cbf3ff445625775b80811c493e8147686bb1eb7fe018c6",
  "0005_instagram_service_role_grants.sql": "faaa3492ac939091826a6848dcbb9dca1ac31ec54797797b8d76224dc729ace2",
  "0006_instagram_content_and_insights.sql": "b6afb56f5a1d989a8d0ab8e2a9a25c99f4263cf51e626e4b191bddb1500574d5",
  "0007_instagram_server_token_access.sql": "e3dde3a57773e4cd82c1bafeb8010508435eb5b7576b5f8218d2a2e3ef45c3e7",
  "0008_mara_media_generation.sql": "023dba5802fcc15105153fbc8daadad0b5ff3b26c5328c618ee381408660628d",
  "0009_marketing_plans.sql": "0ed8a43893eb8f25b2f32985e1accda11c1676b673786fc6ec9066f2d677e24f",
  "0010_plan_to_calendar_workflow.sql": "9a1f24f7d8d54d4376c4236899b72c9bc68bded3b8f9a762881fe08f559b9584",
  "0011_plan_workflow_owner_links.sql": "ee63d7aca83f61f0b066fc2cbfbbe0517f8e9ca68ccbe64e23609573c08ba21b",
  "0012_edit_plan_calendar_approval.sql": "6e1a63af49e6eb5bfef1cdf747d8d10465cdfdfaa2d41d7312514dbceedbff5a",
  "0013_weekly_plan_recommendations.sql": "0eeb2d827c61fd7649db78c6673cdd00a37ba841c520c4367eae64552b40a811",
  "0014_weekly_plan_automation.sql": "943e84014f89e84d7970e584313a96f549e33e45262fb403c15bcea8bf73de08",
  "0015_autopilot_internal_approval.sql": "2b54320223177b291721de1ee06d141ced9da361bed1b5bf97505725a5b4e9eb",
  "0016_reel_draft_assets.sql": "13718be06394e172bd27bd3210b08e124add6bc43fb68fa837d81d0fde4eda75",
  "0017_reel_asset_pack.sql": "3b2fa62ba9b9a44e9550e2fbb78a9999dc2b1b1729ec30371b298d65b932e8bd",
  "0018_email_sms_delivery.sql": "ad9e65dbfae075082e79a73b53a3e67a7f515892001e0a84394ea2bd8e5d6fe8",
  "0019_contacts_audiences.sql": "48bfc631c9344c1b609cf967bdd24743c1720d1f578ccd2a51795ea6e213b091",
  "0020_audience_campaigns.sql": "e1438d134eb7a7e9a9dcbb82e3aeda0c351996b91c11f1a041890f1a89a05c54",
  "0021_instagram_post_studio.sql": "ccb3e54c56abca8c2f570114da526037d764ff372dd5288ade9e608be9254cda",
  "0022_instagram_auto_publishing.sql": "d37c3f56a3b202de32446b4edaf85b0104bb9fd4d123361197771543469c0eca",
  "0023_instagram_token_key_rotation.sql": "ba59cb267b93ba4cb7230b895711ee85764ebea2de2a1dc812dcf31edbd06151",
  "0024_instagram_story_publishing.sql": "b0f1a8f3edffece6bda08cf1192601f6dfff6c49c04cd30f17f3f1bc33c2d7ed",
  "0025_mara_media_video_generation.sql": "4968e446532ee17f26c243a5db716afb884713ede96bf94eacaf0ad9d9158426",
  "0026_mara_media_brief.sql": "22fd9837a6b53affe69f5718b72255a7593d3f7fab593d970a13883b3acbddb5",
  "0027_mara_media_provider_diagnostics.sql": "cc8db8d3766bb2b91dff6936a15f1e5f2675701763e6d1dc5bdb62881c551d2f",
  "0028_openrouter_video_job_metadata.sql": "d5eb3afcc5981729c4fa4630660d7a3b95d45147f68854b904918d47b05b64f1",
  "0029_workflow_timezone_and_slots.sql": "71ef9fd0fdcd644c834cea4208e44f3bfcd9f9e2b9ce9b7a866bae723564b2e0",
  "0030_publish_queue_waiting_for_media.sql": "8ed01aee66519d5fccfc14fd115b90d3faccd532eefdec16b3bb0a0bc5c2ec85",
  "0031_ai_media_spend_control.sql": "4494a1f37fd82b8d3cef68fac8976112f26525185a5a01fac3c28cab453794f5",
  "0032_instagram_performance_intelligence.sql": "71464373084673062999b032a3afd326f3dd0cc77608305ee785d9f377669d69",
  "0033_automated_campaigns.sql": "4e32fcea1e39d1b0a4c6e98b9942ebfe09ce520f36300bec1fe84aca28ed3db8",
  "0034_automated_campaign_shape_check_fix.sql": "ceaebb04bcc44de303c207e0d622bb07fbd31f4ecc1ada5926215f65bd049147",
  "0035_voom_plans_credits.sql": "85db3594e25c01e2c930df7e3bb01ac61f456fc0e64b7a3156bcff15c4d8ccba",
  "0036_mara_campaign_intelligence.sql": "6672cd703ad012de519c384b78ae7a70e4ed0dcec118555dc57bf97436a04217",
  "0037_campaign_action_schedule_guard.sql": "39ec61b433428906dbcd4787e6a3a2adf39aa39924a49c10ae60999ec5fcedb0",
  "0038_campaign_instagram_format_edit.sql": "08f4913860db5e167c2194e8c319f639a49a8c13d7306c933556d5fd55a9af20",
  "0039_automation_coordinator.sql": "5667522bd0e9a3299c9b4fef4bbe54d764d73385b42d3829ecf2b6c947a463a3",
  "0040_email_automation_v2.sql": "d653f60910fb0b715bff7e3a9f654f1f3a2bc400569ef46c4965a55b7f227e6f",
  "0041_branded_email_engine.sql": "6456a1dd002f84c79901e93224ab50d5477633dbd00d502f12d05c72140f925b",
  "0042_branded_email_url_regex_fix.sql": "0d6709dd2d036672bb195d419d9af36469ed3de671496b64537eaa435efce76d",
  "0043_plans_credits_safety.sql": "e0e55e2290bb3b5d04f948e16bf0242635315bff587c39e81f0b5bb09b8a793a",
  "0044_email_flow_durable_claims.sql": "28c3a7966bc27093745b2c157e590c11f92c5237d5a734fe8cbc082ee555855d",
  "0045_campaigns_v3_unified_channels.sql": "596b8ac1e3b18843b70f8d5972325cbe7405d6ff3ba36e48e37a668585eb0cf0",
  "0046_multi_social_core.sql": "172703dba9bc5cd7dc5255fc61cc543a09ceb79c16db3d0bd72bdf146896ab4e",
  "0047_youtube_provider.sql": "e8ddb02057e3d682db612efdf423ac3ad529421deae5a708867e5ad322cb0a61",
  "0048_youtube_oauth_state_acl.sql": "1bb3e9af63dfbcdcc45f748d883a6fdb7ee3287a3e21dc93dcd1d3fb3c5ed57d",
  "0049_tiktok_provider.sql": "ba8295902762a365c519646a22899af783c256bad26ff655cffefbf90b2a9ab7",
  "0050_approval_state_write_lockdown.sql": "44466d853ef43dd5e92a81812cc2bcb28477ee1f043df022e290ba6e7fdcbd0c",
  "0051_ai_request_rate_limits.sql": "d7d8a56293314dbd2c60a6de608e7d9544bf7bfbb618cea2f692f5a6ce46de6a",
  "0055_trend_intelligence.sql": "93195e8ccb486bb111d7db02f27d65fbb55b7dc1a8e9b810bc463623d82a9753",
  "0056_trend_mara_workflow_context.sql": "b5eee7eba12b1c3c0cc9f626f7c989b7ebbe733a54a65126dc22a4a54d7580c3",
  "0057_wikidata_event_source.sql": "4bf4a1558b274fd6a67c02a1cac5ac4d24a8b4509c0862ef8df5df2c7180a201",
  "0058_universal_trend_sources.sql": "80366e406c0f87c227a121d82286251871e0851c3217addc32fe4c0915f151ef",
  "0059_automation_emergency_pause.sql": "2f3cd6d98c25866c9367eccd5948f69d86f941312e9041185ea57f09e951ca9a",
  "0061_ai_usage_cost_tracking.sql": "f7ed926eb0387d6e1e59a2ff40848167af3ec93d67f5f1a2ac00d3db17064eae",
  "0062_linkedin_personal.sql": "fa430a4c36c83fc5a38e320605dbae436403018e91c2af5c05de5118862b0a53",
  "0063_native_plan_video_generation.sql": "488ed1b6cc767d43285c873b8b525d0b7f2e6291107b56585369fbcd1b061554",
  "0064_youtube_uploaded_video.sql": "c2beaad1a8119cc23df62dde63b472d1ffbb6c3e6af9083efe3cebd3fc9b2a87",
  "0065_youtube_data_retention.sql": "2f612e4070dc2ed95d0fcbc463fe56dfe9d0618c806259f00a8002964de0a1f5",
  "0066_youtube_resumable_uploads.sql": "ce70685585713b55a1084b346c4fc8007ebcb25666e3c003a5519f1b705c731b",
  "0067_youtube_upload_cleanup_fairness.sql": "44d6582dd758ba3227ebcc5ff0eb1b167240d0ab18b052f8752ed8ecb9b218aa",
  "0068_instagram_token_renewal.sql": "bf826ae0fad0bbdfc74c331685845690426adce6c897670db34836839c347992",
  "0069_youtube_deletion_delivery.sql": "a4ae6b3c923e2c0e02a1716a24abf93e7d0403bff8ba388b786439f504ab33f9",
  "0070_plan_slot_generation_leases.sql": "eabe420c477dd75961ed93e1d7702f0fd506ca4634876e96ad07ffd1b62e15cb",
  "0071_automation_mode_entitlement_guard.sql": "27dc3795ff9d93abc6f7c832d40a00de23611208cfda48e83a19e0c88cd75de6",
  "0072_coordinator_email_flow_authorization.sql": "20f70f69dabe1a3d0b2a01c80230a6c4a67675ac7b93438b8790199512267c98",
  "0074_voom_transactional_email.sql": "f672166284ec33f3728b60ed5c935e43a8dc3a7f64fac3448ddd2d8262069c84",
  "0075_brand_kits.sql": "bbba05dfbc48e3ee03e77481056cc0fce44206ce2343f1d23845828ffd74577b",
  "0078_instagram_callback_receipts.sql": "e1c7f3c1d64205ae9574f039bca03673de88dce52ac04312e81716d2ab2a1a94",
  "0080_approval_safety.sql": "870c13f40bac51852e69ec99ce918cf2aa9c84e4307fca1cc5123a0c9629d9c1",
  "0083_tiktok_manual_video_attachment.sql": "52e964c21659517595634fc66de7a65b2507a8decefc4d1dfb6da9f2ddec7d41",
  "0084_tiktok_approval_sync.sql": "ecc67751451e8581163b4fcc968b11106e746e3c4abb02da3065e3622ae0e8e0",
  "0085_cancelled_approval_versions.sql": "87d4d9ce36a8d6edfe3a64b25199e7899318f03f1fe8129288789ce61aad59fd",
  "0086_atomic_plan_weekly_note.sql": "1ed7f1d22d9c8483b5e661b012bd1319d319b07e4e3948e11ef926fc8e8ca4f7",
  "0087_new_account_starter_images.sql": "a6c10fe697b2e003902c9a70f599ffaa91b6029c9c0923e2cd0f1e0831b44cee",
  "0091_google_only_admission.sql": "f3aaea9da5732004ed4cbaefe77a18ef3bc57bc1137bedc543f949ab2de8055f",
  "0093_admin_plan_credit_grants.sql": "8448f9e62989f6bf4987839ec09bf94c6bdd749f7436e1f1622f20c5050f7df5",
  "0094_google_self_service_connect.sql": "3f647ad17fde6f8c19869a1cc6165382f948a8f3a3e8bc5d9252d317d4f1a220",
  "0095_postonce_tiktok_provider.sql": "d761902766e391daa406ba59bdea076f8d8154803f62b9b3f5cc24d3a55d6fb2",
  "0096_postonce_partner_contract.sql": "4355f3e97b755db03630794fc34a5db51ab3929f218dba8e1755b896c0f7075d",
  "0097_postonce_durable_media.sql": "0fa4be55ced92c180828d0aaa89d9e30d073faf57a2ab15c35095da6728b1358",
  "0098_postonce_single_send_authorization.sql": "0ebe0b1634941bab903b573e2f93e70c112a96a40b4ac291cd82408bfe695efe",
  "0099_postonce_service_role_grants.sql": "bbc995d907a7cd2cb87e513c36b9904421d2c1aa75546e1f1c03fcea999441db",
  "0100_postonce_service_role_hardening.sql": "f3db7416215568bd6fae857ab1f47f872a4c0ee0adda244bcd66b1d31c664990",
  "0102_instagram_granted_scopes.sql": "c56ebeb268e39298b5f00555aef052c69343ce0a1c8af8ce31beaf8ad0d751fb",
  "0103_postonce_public_send_authorization.sql": "13439ba68d945f709a85e56ff821ff4cdf8e956ec7c59d18bbb32ad135313e4a",
  "0104_tiktok_resumable_uploads.sql": "7ef9e50c90749aa4079760db832bf77692ffa813688f2e2250b3f7cc8705bb60",
  "0105_postonce_customer_release.sql": "0282321ba97309752b9ce5717f002d385f18133b8f3ddec9ad22eba63d84b763",
  "0106_postonce_automatic_customer_activation.sql": "10369c8e7b288fec6423f9bd660e89c292a97fbd86c0142e04f589174081b0c2",
  "0107_post_draft_asset_video_size.sql": "01dbc32b87681eccc32dc0d4cea0b5989eeb7808c17c79cfee028265b4da9304",
  "0108_mara_video_atomic_asset_attach.sql": "9b889bc5a6d9f3c49857f88a3ba24e761ec4ab8367974178ee1c83ca98d23cc0",
  "0109_autopilot_media_approval_guard.sql": "95d34df243bf164aed452ee793784db6a255a2ec43d9b687769a91b841dcb174",
  "0110_plan_slot_attempts.sql": "0c416a1aaabd76b8768c40fbdd6ea8a6e74cc817e7fdde7461554a1ca3350e89",
  "0111_plan_channel_opt_outs.sql": "bbbce7a5622ffe8647a009fc95ac2d3473bb71f281b4d9e246ec81772d7de4d9",
  "0112_workflow_image_atomic_attachment.sql": "426d322e4ba5f989d2b6e5625378f08411d0440333550c01cd4592a2abb611ab",
  "0113_video_preparation_claim.sql": "202d0ed6678c4d8d843f032e02405dcc3d60d565360d16ceeab88ff093ff881f",
  "0114_media_operator_reconciliation.sql": "44a436781c740f5b89320555a4d7c8d449a848f0aa3a85a874c3a0abb1bff7b0",
  "0115_plan_slot_definite_recovery.sql": "a9d34077d7c02e214dfb5437f31609e983591630cc9d57445ac2c0abea9eebc5",
  "0116_video_planning_recovery.sql": "64737cd38d7af6c6e00a2c22bd03012b0874b21837388b65311baa8caba3c393",
  "0117_account_storage_erasure.sql": "2f19f1022c7d1e4024c5420a17d67e84f3b9273e05a5da6a7a97831d39df43f0",
  "0118_live_session_required.sql": "65f6c42e55aeed6a1ac83c45b605dceda108568b1ced1b82efaec7e144a56d6a",
  // Admin console.
  "0119_admin_control_plane.sql": "e0c354ab8b9fa3c2e69de6ef374202c00c55808acadd45e66075ceb84ee5c79e",
  "0120_admin_invitations.sql": "a2d6846b4c055a8c2d664f288d131a0fff1d756acff070d7d164839b14fef4b0",
  "0121_admin_audit_denial_throttle.sql": "bfefe4f834ac54391e2ae329260b34c2f57309b3f07c1fffb247bc67ba57812a",
  "0122_admin_operator_and_worker_history.sql": "d36ac8c4782cb08a3d7ccca4cc3d960afc4862c01349d2e65b3159f1a5f0f753",
  "0123_admin_team_read.sql": "248c442031a7f60791d762bab13c5c07e1766a900c3bddf646b148d8dc036c20",
  // Provider-reported AI cost.
  "0124_provider_reported_cost.sql": "986dfedaa7974d559476334bf369d9884be9382df865182f0e3d7b23f4e412b2",
  // Finding failed videos whose credits were not returned.
  "0125_failed_video_refund_sweep.sql": "26bd640ea6de05cd3bdae315a6de88f91f64e13e5b3d8344ca865335bf628bb6",
  "0126_legal_acceptances.sql": "b4cc3ec11dcb2ade1e7ecacc051b1cac4803abd1ef2a6d99ccb4fb496d57c95f",
  // Creative Lab: staff only, staging only until separately approved.
  "0127_creative_lab.sql": "fa847825fe6e9ceffb9475a462769aaa6ee88982ee97a109cb1ff9d019e50f94",
  // Creative Studio: staff only, staging only until separately approved.
  "0128_creative_studio.sql": "8d785c982402a1fff277c488fbda9922f2ea8c97bc6231d8072ddf9130408aa6",
  "0129_creative_studio_edit.sql": "083f881f8de24e8d1422223ad6397dc18108357aa2779e321a7ac10095997141",
  "0130_creative_studio_final.sql": "ea481764f9023d0f6d91f5398e5f5f595d4dc2cc9ec0f980947f037243213f29",
  // Films for customers: staging only until separately approved.
  "0131_creative_studio_customers.sql": "29241e51a8954f41c6bf8022aa43c0d1b4efcb10ffbc1fd6f1cd843977ff01c4",
  // Who has films, the stop switch and settling of spending: staging only until separately approved.
  "0132_creative_studio_control.sql": "87cbd825b77881904335cb67c2a3eb6bf38030f538328b286292f16dc5090f5a",
  // Pilot: weekly limit, one customer at a time, budgets opened by an operator.
  "0133_creative_studio_pilot.sql": "0942e3a97fdd671a1daf8cc92eb3178682ce8f84155e6be8557046c04b989b2d",
  "0134_creative_studio_posts.sql": "151fd92378bbcd34556fa38d26048bf956b9189388344c658ab3bc7d9762979b",
  "0135_creative_studio_switch_where.sql": "adce7dd56f04a9e1da31ec432d0a615b1e1a6d4e5e8b15a6bed9279c17fb252f",
  // Weeks customers asked for finish by themselves: not applied anywhere until separately approved.
  "0136_weekly_plan_requests.sql": "8bb021a423ed575c02775a3a735312589ee1dfdff5790c63e32dbc1fd3e8e4f8",
  // Full-size Studio films go into planned posts: not applied anywhere until separately approved.
  "0137_studio_film_size.sql": "9fb65b478cd97c65b23e4897dae057f9b5342ad0f90a80eb1f91d0c7c5e544a0",
};

/** The checked-in migrations, and any list a test applied, are exactly the reviewed ones. */
export function assertReviewedMigrations(applied = null) {
  const reviewed = Object.keys(REVIEWED_MIGRATIONS);
  assert.deepEqual(readdirSync(DIR).filter((name) => name.endsWith(".sql")).sort(), reviewed, "only reviewed migrations are checked in");
  if (applied) assert.deepEqual([...applied], reviewed, "every reviewed migration applied, in order");
  for (const [name, sha256] of Object.entries(REVIEWED_MIGRATIONS)) {
    assert.equal(createHash("sha256").update(readFileSync(new URL(name, DIR))).digest("hex"), sha256, `${name} is unchanged since its review`);
  }
}
