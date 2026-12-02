---
title: Nginx.conf--（负载均衡） 基本配置说明
tags:
  - Nginx
categories:
  - 服务与中间件
  - 高可用
description: 负载均衡建立在现有网络结构之上，它提供了一种廉价有效透明的方法扩展网络设备和服务器的带宽、增加吞吐量、加强网络数据处理能力、提高网络的灵活性和可用性。
abbrlink: fpqntvyq
permalink: fpqntvyq/
date: 2022-12-14 12:11:22
---

# 一、正向代理

## 概念



位于客户端与原始服务器之间的服务器，为了获取原始服务器数据，客户端向代理服务器发送请求并指定请求目标（原始服务器），然后代理服务器接收请求并转换给原始服务器，并将响应数据返回客户端。



**正向代理是客户端使用的，对客户端进行代理，客户端知道并主动使用代理**

## 作用

- 访问原来无法访问的资源，FQ
- 可以做缓存，加速资源的访问
- 对客户端上网进行认证授权
- 上网行为管理，记录用户访问记录

# 二、反向代理服务器

## 概念



客户端发送请求到服务器（客户端认为是原始服务器，实际上是一台反向服务器），反向代理服务器接收请求并将请求转发给内部网络中的多台集群服务器，并装饰响应的数据返回给客户端



**反射代理一般用于服务器集群，分布式等，实现负载均衡**

## 作用

- 负载均衡，提高处理和响应速度
- 保证内网的安全，隐藏服务器的信息，防止`web`攻击

## 配置

**使用Nginx作为其他服务器**

### 步骤

#### 1.创建虚拟主机配置文件，并配置反向代理

```nginx
#cd /etc/nginx/conf.d/
#cp /default.conf proxy.conf
#vi /proxy.conf

upstream   tomcat_server {

         server 192.168.1.66:8080  weght=1

}

server {

 

        listen    80;

        server_name  www.tomcat.com;

        location / {

            proxy_pass http://tomcat_server;   #指定何理的后台服务器

           }

}
```

**重启服务**`nginx -s reload`

#### 2.配置域名解析**

#### 3、访问：可直接通过www.taocat.com 访问[http://192.168.1.66](http://192.168.1.66/):8080

# 三、负载均衡

## 1.概念



反向代理服务器将接收到的请求按照一定的规则分发到不同的服务器进行处理，从而提高系统响应和处理速度，称为负载均衡



## 2.配置

```nginx
#vi /proxy.conf

upstream   tomcat_server {

server 192.168.1.67:8080 

server 192.168.1.68:8080

server 192.168.1.69:8080

}

server {

 

        listen    80;

        server_name  www.tomcat.com;

        location / {

            proxy_pass http://tomcat_server;   #指定何理的后台服务器

           }

}

可以写成

    #其他页面反向代理到tomcat容器

        location ~ .*$ {

            index index.jsp index.html;

            proxy_pass http: http://tomcat_server;

        }
```

## 3.访问

```bash
默认轮循

可直接通过www.taocat.com 访问http://192.168.1.69:8080、http://192.168.1.67:8080 、http://192.168.1.68:8080
```

# 四、Nginx服务器之负载均衡策略



　负载均衡用于从`upstream`模块定义的后端服务器列表中选取一台服务器接受用户的请求。一个最基本的`upstream`模块是这样的，模块内的`server`是服务器列表：



```nginx
**#动态服务器组**

    upstream dynamic_zuoyu {

        server localhost:8080;  #tomcat 7.0

        server localhost:8081;  #tomcat 8.0

        server localhost:8082;  #tomcat 8.5

        server localhost:8083;  #tomcat 9.0

}
```

**在`upstream`模块配置完成后，要让指定的访问反向代理到服务器列表：

```nginx
    #其他页面反向代理到tomcat容器**

    

location ~ .*$ {

        index index.jsp index.html;

        proxy_pass http://dynamic_zuoyu;

    }
```

　**这就是最基本的负载均衡实例，但这不足以满足实际需求；目前Nginx服务器的`upstream`模块支持6种方式的分配：**

## 1、轮询



最基本的配置方法，上面的例子就是轮询的方式，它是`upstream`模块默认的负载均衡默认策略。每个请求会按时间顺序逐一分配到不同的后端服务器。



**有如下参数：**

**注意：**

1. 在轮询中，如果服务器down掉了，会自动剔除该服务器。

2. 缺省配置就是轮询策略。

3. 此策略适合服务器配置相当，无状态且短平快的服务使用。

   ```nginx
upstream backserver {
   
   server 192.168.0.14;
   
   server 192.168.0.15;
   
   ```

}
   ```
   
   

## 2、weight

**权重方式，在轮询策略的基础上指定轮询的几率。例子如下：**

​```nginx
#动态服务器组

    upstream dynamic_zuoyu {

        server localhost:8080   weight=2;  #tomcat 7.0

        server localhost:8081;  #tomcat 8.0

        server localhost:8082   backup;  #tomcat 8.5

        server localhost:8083   max_fails=3 fail_timeout=20s;  #tomcat 9.0

}
   ```



在该例子中，weight参数用于指定轮询机率，weight的默认值为1,；weight的数值与访问比率成正比，比如Tomcat 7.0被访问的机率为其他服务器的两倍。


**注意：**



1. 权重越高分配到需要处理的请求越多。
2. 此策略可以与`least_conn`和`ip_hash`结合使用。
3. 此策略比较适合服务器的硬件配置差别比较大的情况。

## 3、ip_hash



指定负载均衡器按照基于客户端IP的分配方式，这个方法确保了相同的客户端的请求一直发送到相同的服务器，以保证session会话。这样每个访客都固定访问一个后端服务器，可以解决session不能跨服务器的问题。



```nginx
#动态服务器组

upstream dynamic_zuoyu {

    ip_hash;    #保证每个访客固定访问一个后端服务器

    server localhost:8080   weight=2;  #tomcat 7.0

    server localhost:8081;  #tomcat 8.0

    server localhost:8082;  #tomcat 8.5

    server localhost:8083   max_fails=3 fail_timeout=20s;  #tomcat 9.0

}
```

**注意：**

1. 在`nginx`版本`1.3.1`之前，不能在`ip_hash`中使用权重`（weight）`。
2. `ip_hash`不能与`backup`同时使用。
3. 此策略适合有状态服务，比如`session`。
4. 当有服务器需要剔除，必须手动`down`掉。

## 4、least_conn

把请求转发给连接数较少的后端服务器。轮询算法是把请求平均的转发给各个后端，使它们的负载大致相同；但是，有些请求占用的时间很长，会导致其所在的后端负载较高。这种情况下，least_conn这种方式就可以达到更好的负载均衡效果。

```nginx
   #动态服务器组

upstream dynamic_zuoyu {

    least_conn;    #把请求转发给连接数较少的后端服务器

    server localhost:8080   weight=2;  #tomcat 7.0

    server localhost:8081;  #tomcat 8.0

    server localhost:8082 backup;  #tomcat 8.5

    server localhost:8083   max_fails=3 fail_timeout=20s;  #tomcat 9.0
```

}

**注意：**

1. 此负载均衡策略适合请求处理时间长短不一造成服务器过载的情况。

## 5.第三方策略



**第三方的负载均衡策略的实现需要安装第三方插件。**



### 1. fair

**按照服务器端的响应时间来分配请求，响应时间短的优先分配。**

```nginx
动态服务器组

upstream dynamic_zuoyu {

    server localhost:8080;  #tomcat 7.0

    server localhost:8081;  #tomcat 8.0

    server localhost:8082;  #tomcat 8.5

    server localhost:8083;  #tomcat 9.0

    fair;    #实现响应时间短的优先分配

}
```

### 2. url_hash

　　

按访问`url`的`hash`结果来分配请求，使每个`url`定向到同一个后端服务器，要配合缓存命中来使用。同一个资源多次请求，可能会到达不同的服务器上，导致不必要的多次下载，缓存命中率不高，以及一些资源时间的浪费。而使用`url_hash`，可以使得同一个`url`（也就是同一个资源请求）会到达同一台服务器，一旦缓存住了资源，再此收到请求，就可以从缓存中读取。　



```nginx
#动态服务器组

upstream dynamic_zuoyu {

    hash $request_uri;    #实现每个url定向到同一个后端服务器

    server localhost:8080;  #tomcat 7.0

    server localhost:8081;  #tomcat 8.0

    server localhost:8082;  #tomcat 8.5

    server localhost:8083;  #tomcat 9.0

}
```

# 五、动静分离

## 问题

tomcat在处理静态资源时效率不高，默认情况下所有资源都由tomcat处理，会导致web应用响应慢，占用系统资源**

## 解决

- 将静态资源交由`Nginx`处理，动态资源仍由`tomcat`处理，实现动静分离。
- 实际上就把`Nginx`作为静态资源服务器

## 配置

### 编辑虚拟主机配置文件

```nginx
vi taobao.conf
server{

        listen 80;

        server_name erp.zh-jieli.com;

        location / {

            index index; #默认主页为 /index

            #proxy_pass http://jieli;

        }

        location ~ .*\.(js|css|ico|png|jpg|eot|svg|ttf|woff) {

            proxy_cache cache_one;

            proxy_cache_valid 200 304 302 5d;

            proxy_cache_valid any 5d;

            proxy_cache_key '$host:$server_port$request_uri';

            add_header X-Cache '$upstream_cache_status from $host';

            proxy_pass http://static.zh-jieli.com; //查找位置

            #所有静态文件直接读取硬盘

            #root /var/lib/tomcat7/webapps/JieLiERP/WEB-INF ;

            expires 30d; #缓存30天

        }

        #其他页面反向代理到tomcat容器

        location ~ .*$ {

            index index;

            proxy_pass http://zh-jieli.com;

        }

    }

    server{

        listen 808;

        server_name static;

        location / {

 

        }

        location ~ .*\.(js|css|ico|png|jpg|eot|svg|ttf|woff) {

            #所有静态文件直接读取硬盘

            root /var/lib/tomcat7/webapps/JieLiERP/WEB-INF ;

            expires 30d; #缓存30天

        }

}

 
```

# 六、高并发处理

1. 负载均衡：集群
2. 动静分离：使用`Nginx`、`cdn`
3. 缓存：以空间换时间，提高系统效率
4. 限流：流量控制
5. 降级：服务降载