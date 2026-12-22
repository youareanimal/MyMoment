import assert from "node:assert/strict";
import test from "node:test";
import {finishSync,indexLine,filesLine,syncBadge,failureLabel} from "../ui/sync-status-model.ts";
test("scan totals and index source files are not confused",()=>{
 const file={checked:2,updated:1,unchanged:1,rejected:0,partial:0,unavailable:false,reasons:[]};
 const report={total:2000,reused:1980,unreadable:0,pending:0,lol_index:file};
 assert.equal(finishSync(report,1).state,"success");
 assert.match(indexLine("英雄联盟",file),/2 个来源文件/);
 assert.ok(!indexLine("英雄联盟",file).includes("2000"));
 assert.ok(filesLine(report).includes("复用")); assert.match(indexLine("无畏契约"),/未提供/);
});
test("failed or partial attempt is never shown as a previous success",()=>{
 const report={total:30,reused:24,unreadable:1,pending:0};
 assert.equal(finishSync(report,2).state,"partial");assert.notEqual(syncBadge.failed,syncBadge.success);
 assert.equal(failureLabel("private path C:/user/demo.sqlite database is locked"),"索引数据库正被占用");
 assert.ok(!failureLabel("C:/private/index").includes("C:"));
});
