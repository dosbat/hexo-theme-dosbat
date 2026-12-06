## 归档时使用相对成员名

在空练习目录创建以下文件与归档。通过 `-C` 让成员路径从 `data` 内开始，归档仅包含明确指定的文件。每步成功后再继续，恢复路径与原目录分开。

~~~bash
set -e
mkdir data restored
printf 'region=lab\n' > data/settings.ini
printf 'INFO ready\n' > data/app.log
tar -czf lab-backup.tar.gz -C data settings.ini app.log
tar -tzf lab-backup.tar.gz
tar -xzf lab-backup.tar.gz -C restored
cmp data/settings.ini restored/settings.ini
cmp data/app.log restored/app.log
printf '%s\n' 'Restore verified'
~~~

## 将恢复纳入例行验证

清单预期列出 `settings.ini` 和 `app.log`。`cmp` 无输出表示两份文件一致。实际备份应从稳定的文件视图读取，数据库优先使用它自身的备份方式。恢复不熟悉的归档前先审查来源与成员清单，在新的工作目录使用普通账户操作。 [GNU tar 官方手册](https://www.gnu.org/software/tar/manual/html_node/index.html)
