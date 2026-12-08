# 串口采集原型

在项目安装 Node.js 依赖后，运行独立服务：

```sh
node src/app/server/benchrelay-serial.js --port COM3 --baud 115200 --log capture.bin
```

`--log` 必须指向不存在的文件。按 Ctrl+C 结束采集。服务输出本次会话的本机读取 URL 和 bearer token。`GET /read` 需要 `Authorization: Bearer <token>`，返回 Base64 原始字节、缓冲区起止偏移、下次读取偏移和已丢失字节数。`offset` 指定续读位置，`limit` 指定最大字节数。不带 offset 时返回最近数据。令牌仅供可信的本机读取者使用。

已安装虚拟 COM 对时，可传入 `--virtual-port COM4`，让服务打开虚拟对的一端，工程师用 electerm 打开另一端。服务将物理端接收的字节转发到虚拟端，并将虚拟端输入转发到物理端。虚拟端 DTR、RTS 和 BREAK 不会转发。两个端口使用相同波特率及 8N1 配置。

当前为独立采集和工程师桥接原型。读取接口只支持读取，MCP、关键词等待、Agent 写入申请和人工批准界面尚未实现。偏移量仅对当前进程会话有效。Windows 虚拟 COM 和实际设备尚需验证。
