-- OAuth 授权范围：授权码与访问令牌记录 scope（空格分隔多值），存量数据默认 basic
ALTER TABLE "OAuthAuthorizationCode" ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'basic';
ALTER TABLE "OAuthAccessToken" ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'basic';
