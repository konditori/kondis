#!/usr/bin/env bash

read_env_or_file() {
    local var_name="$1"
    local file_var_name="${var_name}_FILE"

    if [[ -n "${!file_var_name}" && -f "${!file_var_name}" && -s "${!file_var_name}" ]]; then
        cat "${!file_var_name}"
    else
        echo "${!var_name}"
    fi
}

POSTGRES_DB=$(read_env_or_file "POSTGRES_DB")
POSTGRES_USER=$(read_env_or_file "POSTGRES_USER")
POSTGRES_PASSWORD=$(read_env_or_file "POSTGRES_PASSWORD")

unset POSTGRES_USER_FILE
unset POSTGRES_PASSWORD_FILE
unset POSTGRES_DB_FILE

export POSTGRES_DB POSTGRES_USER POSTGRES_PASSWORD
