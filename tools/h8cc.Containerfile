# Optional C front end when h8300-linux-gnu-gcc isn't installed on the host.
# The 891flash mise environment supplies the native assembler and linker.
FROM registry.fedoraproject.org/fedora:44@sha256:db99246427f7ed618f836363686e0aae7397821493e6cbf35f4edf06348b2683
RUN dnf -q -y install gcc-h8300-linux-gnu-16.2.1-1.fc44 && dnf clean all
