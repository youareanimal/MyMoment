# 更新镜像维护

客户端无需账号。优先直连 CloudBase 的 `mymoment-updates/releases.json` 查询版本与跨版本说明；如果清单不可读、格式不符或没有当前渠道的有效候选，则直连 GitHub Releases。清单超过 24 小时未刷新时再向 GitHub 核对；即使 GitHub 不通仍可使用原有效清单。同一个选定版本的 ZIP 先走 CloudBase，连接错误、内容不完整或 SHA-256 不符时，再用 GitHub；两路下载均遵循原有系统代理策略。不改动本机代理。稳定渠道排除草稿和预览版，预览渠道可选两者中更新的非草稿版本。公开的 SHA-256 证明包与清单一致，不是独立代码签名。

## 发布顺序

GitHub 仍是发行记录来源。Release workflow 成功后，受保护的 main 分支运行 **Mirror public releases to CloudBase** 作业。它校验最新正式版和最新预览版的 ZIP 与校验文件，再上传版本对象，匿名重新下载核对字节，最后发布清单。已有版本文件必须相同才会跳过，绝不覆盖。清单中的历史版本不保证都有镜像。镜像同步失败会让镜像作业失败；不会撤回已发布的 GitHub Release。

更新源：
```
https://mcp-d8g7q8ars1c8af365.api.tcloudbasegateway.com/v1/storages/object/public/mymoment-updates/releases.json
```

## 管理员一次性设置

1. 在 CloudBase 的身份认证中创建一个**专用普通发布账号**，取得真实用户 ID（JWT 的 sub）。不要使用管理员、服务角色或腾讯云账号密钥。
2. 私有写入，公开读取。对 `storage.objects` 启用行级权限，并检查现有策略不会独立授予匿名用户或其他账号写入权限。下列 SQL 是供环境管理员审核的模板，不会由 CI 自动执行；将占位符替换为该发布账号的真实 ID。已存在的清单可更新，不要求它由新账号创建。除了公开 GET 所需的 SELECT，不需要为发布账号授予 DELETE、改写版本包或任意路径写权限。

```sql
CREATE POLICY mymoment_release_insert ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  auth.uid()::text = '<publisher-sub>' AND bucket_id = 'mymoment-updates' AND (
    name = 'releases.json' OR (
      name ~ '^v[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/MyMoment-[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+-win64-portable\.zip(\.sha256)?$'
      AND split_part(name, '/', 1) = ('v' || split_part(split_part(name, '/', 2), '-', 2))
    )
  )
);
CREATE POLICY mymoment_manifest_update ON storage.objects FOR UPDATE TO authenticated
USING (auth.uid()::text = '<publisher-sub>' AND bucket_id = 'mymoment-updates' AND name = 'releases.json')
WITH CHECK (auth.uid()::text = '<publisher-sub>' AND bucket_id = 'mymoment-updates' AND name = 'releases.json');
```

3. 在仓库 **Settings → Environments → cloudbase-updates** 限制只有 main 分支可部署。在此 Environment（非仓库通用 secrets）内设置 `CLOUDBASE_RELEASE_USER` 和 `CLOUDBASE_RELEASE_PASSWORD`。工作流用短期用户访问令牌上传，凭据不会注入客户端或 PR CI。无需在用户电脑安装 CloudBase 插件。
4. 在 **Actions → Mirror public releases to CloudBase → Run workflow** 选择 main，可独立重试，不会创建新的 Release。无凭据、登录/权限失败、校验不一致时应修正而非提升到管理员凭据。若原发行文件被替换，请发新版本，不要覆盖不可变对象。

参考：[用户登录 HTTP API](https://docs.cloudbase.net/quick-start/http-api/introduce)、[云存储 RLS 权限](https://docs.cloudbase.net/storage/pg/data-permission)。
