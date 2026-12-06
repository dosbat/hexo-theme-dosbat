## 按类别统计

列表保留顺序，字典适合按键查值，集合适合去重，元组适合表示固定结构。用下列记录练习统计失败次数，并将同分项按服务名排序。

~~~python
records = [("api", 200), ("db", 503), ("api", 502), ("db", 504)]
failures = {}
for service, status in records:
    if status >= 500:
        failures[service] = failures.get(service, 0) + 1

for service, total in sorted(failures.items(), key=lambda item: (-item[1], item[0])):
    print(service, total)
~~~

输出依次是 db 2 和 api 1。遍历字典时避免增删其键。空集合用 set() 创建，{} 是空字典。

## 练习

用集合记录出现过的服务，比较它与 failures 的键，找出完全没有失败的服务。再加入一个相同失败次数的服务，检查排序是否稳定。
