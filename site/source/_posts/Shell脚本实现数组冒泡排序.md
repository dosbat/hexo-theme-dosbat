---
title: Shell脚本实现数组冒泡排序
tags:
  - 冒泡排序
  - for
categories:
  - 编程开发
  - Shell 脚本
description: 冒泡排序(Bubble Sort),是一种计算机科学领域的较简单的排序算法。它重复地走访过要排序的元素列,依次比较两个相邻的元素,如果顺序(如从大到小、首字母从Z到A)错误就把他们交换过来。走访元素的工作是重复地进行直到没有相邻元素需要交换,也就是说该元素列已经排序完成。
abbrlink: oqj8hfji
permalink: oqj8hfji/
date: 2022-07-08 20:15:36
---

# 脚本

```bash
#!/bin/bash

# 定义数组
arr=(6 5 3 1 8 7 2 4)

# 获取数组长度
len=${#arr[@]}

# 冒泡排序算法
for ((i=0; i<$len; i++))
do
    for ((j=i+1; j<$len; j++))
    do
        if [ ${arr[i]} -gt ${arr[j]} ]; then
            # 交换两个数的值
            temp=${arr[i]}
            arr[i]=${arr[j]}
            arr[j]=$temp
        fi
    done
done

# 输出排序后的数组
echo "排序后的数组为:${arr[@]}"
```

# 注意事项

```text
定义了一个数组arr，然后使用冒泡排序算法对数组进行排序，最后输出排序后的数组。
```