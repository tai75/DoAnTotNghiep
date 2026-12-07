-- AlterTable
ALTER TABLE `messages` ADD COLUMN `client_message_id` CHAR(36) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `messages_conversation_sender_intent_key` ON `messages`(`conversation_id`, `sender_user_id`, `client_message_id`);
